// Modified by DSH ChatChat contributors. See MODIFICATIONS.md.
// Modifications Copyright (c) 2026 DSH ChatChat contributors.

// Local agents: ordinary Bots whose model route is a local agent CLI (Devin
// CLI, Claude Code, Codex, ACP agents). install() scans for the CLIs, registers
// one DSH LLM adapter for the routes it found, keeps the custom agents and the
// Session→CLI-session map in state, and serves the Settings page.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { LlmError, requestImageHandleText, offloadedImageText } from '@deepseek-ai/dsh-llm'
import { splitRef } from '../text.js'
import { output } from '../tools.js'
import { LocalAgentAdapter, WorkerAgentAdapter } from './adapter.js'
import { workerReceipt } from '../../core/runtime/adapter.js'
import { recordWorkerRequest, workerReceipts, workerRequests } from './worker-receipts.js'
import { AcpEngine } from './acp.js'
import { CodexEngine } from './codex.js'
import { ClaudeEngine } from './claude.js'
import { PiEngine } from './pi.js'
import { ENGINES, customRoute, isLocalAgentRoute, validateCustom } from './engines.js'
import { cleanEnv, findExecutable, probeSignIn, probeVersion, refreshSearchDirs } from './discover.js'
import { runtimeScope } from '../runtime-scope.js'

const SIGN_IN = {
  'devin-cli': 'devin auth login',
  'claude-code': 'claude',
  'codex-cli': 'codex login',
  'pi-cli': 'pi (then /login)',
  'opencode': 'opencode auth login',
  'cursor-cli': 'cursor-agent login',
  'gemini-cli': 'gemini',
  'grok-cli': 'grok',
  'cline': 'cline auth',
  'qwen-code': 'qwen',
  'goose': 'goose configure',
}

const SIGNED_IN_TTL_MS = 60_000

const spawnEngine = (kind, route, spec, sessionDir) => (kind === 'acp' ? new AcpEngine(route, spec, { findExecutable })
  : kind === 'codex' ? new CodexEngine(route, spec, { findExecutable })
    : kind === 'pi' ? new PiEngine(route, spec, { findExecutable, sessionDir })
      : new ClaudeEngine(route, spec, { findExecutable }))

export function install(rt) {
  const { ctx, state } = rt
  const mode = rt.config?.localAgentRuntime ?? 'embedded'
  if (!['embedded', 'worker'].includes(mode)) throw new LlmError('Unknown local agent runtime', 'INVALID_REQUEST')
  // state.localAgents is replaced by the state load after install; read it
  // each time instead of holding the pre-load object.
  const store = () => {
    const live = state.localAgents ??= { custom: [], sessions: {} }
    live.custom ??= []
    live.sessions ??= {}
    return live
  }

  const customAgents = () => store().custom
  const customRouteId = () => store().custom.map(agent => customRoute(agent.id))
  const allRoutes = () => [...Object.keys(ENGINES), ...customRouteId()]

  // Only CLIs found on this machine get a route; the scan result feeds the page.
  const found = new Map()
  let active = true
  async function scan() {
    await refreshSearchDirs()
    if (!active) return [...found.values()]
    for (const route of Object.keys(ENGINES)) {
      const spec = ENGINES[route]
      const path = findExecutable(spec.command)
      if (path === undefined) found.delete(route)
      else if (found.get(route)?.path !== path) found.set(route, { route, name: spec.name, path, version: undefined, signIn: SIGN_IN[spec.id] })
    }
    applyRoutes()
    return [...found.values()]
  }
  async function probeVersions() {
    await Promise.all([...found.values()].map(async (entry) => {
      if (entry.version !== undefined) return
      const spec = ENGINES[entry.route]
      const result = await probeVersion(entry.path, spec.version ?? ['--version'], cleanEnv(spec.env ?? {}), true).catch(() => undefined)
      entry.version = result?.version
    }))
  }
  // Asked only when the list of CLIs is about to show, never at start or for a menu.
  async function probeSignIns() {
    await Promise.all([...found.values()].map(async (entry) => {
      if (entry.signedIn !== undefined && Date.now() - entry.signedInAt < SIGNED_IN_TTL_MS) return
      entry.signedIn = await probeSignIn(entry.path, ENGINES[entry.route].signedIn, { owned: true })
      entry.signedInAt = Date.now()
    }))
  }
  // A signed-out CLI or a slow one never holds back the list for long: each check is bounded.
  async function freshList() {
    await Promise.all([probeVersions(), probeSignIns()])
    return { available: supported(), detected: detected(), custom: customView() }
  }

  let requests
  const Adapter = mode === 'worker' ? WorkerAgentAdapter : LocalAgentAdapter
  const adapter = new Adapter({
    rt,
    admit: async (sessionId, admission) => {
      const agent = await rt.resolveAgent(sessionId)
      const projection = await requests, previous = projection.stateOf(agent.session)
      if (previous?.requestId === admission.requestId) return ctx.sessions.flush(agent.session)
      if (previous) {
        const known = await adapter.inspectRequest(sessionId, previous)
        if (known && ['running', 'waiting-tools', 'completed'].includes(known.state) && !known.delivered) throw new LlmError('Reconnect or stop the previous worker invocation before submitting new input.', 'WORKER_PENDING')
      }
      recordWorkerRequest(agent.session, admission)
      await ctx.sessions.flush(agent.session)
    },
    runtimeFor: () => runtimeScope(rt, 'cli-worker'),
    cancelOnAbort: reason => reason?.kind !== 'disposed',
    imageFor: async (block, signal) => {
      const attachments = ctx.get?.('attachments') ?? ctx.reflect?.get?.('attachments')
      if (!attachments) throw new LlmError('Image attachments are not available in this host.', 'UNSUPPORTED_CONTENT')
      const ref = block.attachment
      const path = attachments.imageHostPath?.(ref)
      const access = path ? { readonlyPath: path } : undefined
      if (block.offloaded) return [{ type: 'text', text: offloadedImageText(ref, access) }]
      // Both CLI adapters inherit DSH's route-independent image limits. Core supplies only the block and signal here.
      const image = await attachments.readImageRequest(ref, adapter.imageRequestTarget('', '', ref), signal)
      return [
        { type: 'text', text: requestImageHandleText(ref, image, access) },
        { type: 'image', data: Buffer.from(image.data).toString('base64'), mimeType: image.mediaType },
      ]
    },
    customAgents,
    findExecutable,
    spawnEngine: (kind, route, spec) => spawnEngine(kind, route, spec, join(rt.home, 'local-agents', 'pi')),
    usedModels: route => usedRefs().map(ref => splitRef(ref)).filter(used => used?.provider === route).map(used => used.model),
    record: sessionId => store().sessions[sessionId],
    saveRecord: (sessionId, record) => {
      store().sessions[sessionId] = record
      void rt.save().catch(() => {})
    },
    presetFor: (sessionId) => {
      const bot = rt.botOf(rt.selfOf(sessionId))
      const room = rt.roomOf(rt.groupOwners.get(sessionId)?.roomId)
      return room?.permission ?? bot?.permission ?? 'workspace-write'
    },
    cwdFor: async (sessionId) => {
      try {
        const agent = await rt.resolveAgent(sessionId)
        return agent.session.header?.cwd ?? rt.workDirOf?.({ botId: rt.selfOf(sessionId), roomId: rt.groupOwners.get(sessionId)?.roomId }) ?? rt.teamFolder?.() ?? tmpdir()
      } catch {
        return rt.teamFolder?.() ?? tmpdir()
      }
    },
    probeCwd: () => mkdtempSync(join(tmpdir(), 'dsb-probe-')),
    toolsFor: (options) => {
      // Only DSH ChatChat's own team tools cross the bridge; the CLI keeps its own.
      const names = new Set([...rt.teamTools.map(def => def.name), 'approve_agent_action'])
      return (options.tools ?? []).filter(tool => names.has(tool.name))
    },
  })

  if (mode === 'worker') {
    const projections = ctx.get?.('sessionProjections')
    if (typeof projections?.register !== 'function') throw new LlmError('Worker recovery requires native session projections', 'WORKER_HOST_CAPABILITY')
    const receipts = projections.register(workerReceipts)
    requests = projections.register(workerRequests)
    void requests.catch(error => rt.warn?.('chatchat: worker request projection failed: %s', error))
    void receipts.catch(error => rt.warn?.('chatchat: worker receipt projection failed: %s', error))
    ctx.effect(() => async () => { await (await receipts).dispose(); await (await requests).dispose() }, 'chatchat: worker receipts')
    rt.workerRequestForResume = async sessionId => {
      if (!rt.isLocalAgentSession(sessionId)) return undefined
      const agent = await rt.resolveAgent(sessionId)
      const pending = (await requests).stateOf(agent.session)
      if (pending) return pending
      if ((await adapter.undeliveredForSession(sessionId)).some(run => ['running', 'waiting-tools', 'completed'].includes(run.state))) throw new LlmError('The previous worker invocation has no durable host admission. Inspect its result before continuing; it is not replayed automatically.', 'WORKER_LEGACY_RESUME_REQUIRED')
      return undefined
    }
    const acknowledge = async (session, event) => {
      const replay = event.data?.message?.source?.replayState
      if (event.type !== 'assistant/message' || event.data?.interrupted || !workerReceipt(replay)) return
      await ctx.sessions.flush(session)
      await adapter.acknowledge(String(session.id), replay)
    }
    ctx.on('session/event', async (session, event) => {
      try {
        await acknowledge(session, event)
        const reason = event.data?.reason
        if (event.type === 'turn/end' && reason?.kind === 'aborted' && reason.reason?.kind !== 'disposed') await adapter.closeSession(String(session.id), 'the host turn was cancelled')
      } catch (error) { rt.warn?.('chatchat: worker session confirmation failed: %s', error) }
    })
    ctx.on('agent/created', async ({ agent }) => {
      try {
        const saved = (await receipts).stateOf(agent.session)
        if (!saved.length) return
        await ctx.sessions.flush(agent.session)
        for (const receipt of saved) await adapter.acknowledge(String(agent.id), { response: receipt })
      } catch (error) { rt.warn?.('chatchat: worker receipt recovery failed: %s', error) }
    })
  }

  let registration
  const supported = () => typeof ctx.llm?.registerAdapter === 'function'
  const usedRefs = () => [...new Set(Object.values(state.bots ?? {}).flatMap(bot => [bot.model, bot.appliedModel]).filter(Boolean))]
  // A route a Bot runs on stays registered when its CLI goes away: the turn then fails
  // with the repair card, and nothing moves the Bot to another run mode by itself.
  const servedRoutes = () => [...new Set([...found.keys(), ...customRouteId(), ...usedRefs().map(ref => splitRef(ref)?.provider).filter(isLocalAgentRoute)])]
  function applyRoutes() {
    // 发现和状态加载都可能晚于 Host 卸载完成，不能再读取服务或创建 effect。
    if (!active || !supported()) return
    const routes = servedRoutes()
    // The initial registration needs at least one provider; an empty replace
    // is legal and keeps the adapter registered with zero routes.
    if (registration === undefined) {
      if (routes.length === 0) return
      registration = ctx.llm.registerAdapter(routes, adapter)
    } else registration.replace(routes)
  }
  // Custom agents hold a route whether or not their command resolves yet; a
  // missing one fails at prompt time with a typed error.
  applyRoutes()
  void scan().catch(error => {
    if (active) rt.warn?.('seal-dot: local agent discovery failed: %s', error)
  })
  // Custom agents arrive with the state load; their routes register then too.
  void rt.load?.().then(() => applyRoutes()).catch(error => {
    if (active) rt.warn?.('seal-dot: local agent state load failed: %s', error)
  })
  // The callback returns the disposer: running adapter.dispose() inside the
  // setup would leave the adapter disposed from the moment it installs.
  ctx.effect(() => async () => {
    active = false
    registration?.()
    await adapter.dispose()
  }, 'seal-dot: local agents')

  // ---------------------------------------------------------------------------
  // Helpers the rest of the host asks.

  const isLocalAgentRef = ref => isLocalAgentRoute(splitRef(ref)?.provider ?? '')
  // What a ref runs on: the local agent's route, or 'model' for DSH ChatChat's own models.
  // Two refs with the same answer share a conversation; two with different ones never do.
  const engineOf = (ref) => {
    if (!ref) return undefined
    return isLocalAgentRef(ref) ? splitRef(ref).provider : 'model'
  }
  // The model the Bot asked for decides, not the one last applied, which lags behind it.
  const engineOfBot = bot => engineOf(bot?.model ?? bot?.appliedModel)
  const localAgentOf = (bot) => {
    const ref = bot?.model ?? bot?.appliedModel
    return ref !== undefined && isLocalAgentRef(ref) ? ref : undefined
  }
  const isLocalAgentSession = (sessionId) => {
    const bot = rt.botOf(rt.selfOf(sessionId))
    return bot !== undefined && localAgentOf(bot) !== undefined
  }

  // ---------------------------------------------------------------------------
  // approve_agent_action: served only to abot sessions; the CLI's permission
  // prompts arrive through it as an ordinary approval card. It stays off
  // rt.teamTools (the catalog every Bot gets) and joins the scope only for a
  // local-agent Bot.

  rt.localAgentTools = [defineTool({
    name: 'approve_agent_action',
    description: 'Ask the user to approve an action you want to take: running a command, changing files, or reaching the network. The agent runtime asks this on your behalf when its own permission system wants a decision.',
    parameters: {
      action: { type: 'string', required: true, description: 'What the action does, in one line' },
      detail: { type: 'string', description: 'The exact command, paths, or arguments, when it helps the decision' },
    },
    output,
    localAgentOnly: true,
    async execute(args, exec) {
      const approval = ctx.get?.('approval')
      if (approval === undefined || exec.agent?.session === undefined) return 'denied: approvals are not available here'
      const text = `${args.action}${args.detail ? `\n${args.detail}` : ''}`
      const outcome = await approval.request({
        agent: exec.agent,
        toolName: exec.name,
        ...(exec.callId !== undefined ? { callId: exec.callId } : {}),
        reason: text.slice(0, 500),
        displayReason: { en: text.slice(0, 500) },
        ...(exec.signal ? { signal: exec.signal } : {}),
      })
      // The adapter decides the CLI's option from this structured result;
      // only an explicit {"decision":"allow"} counts.
      return JSON.stringify({ decision: outcome === 'allowed-once' ? 'allow' : 'deny' })
    },
  })]

  // ---------------------------------------------------------------------------
  // The Settings page's endpoints.

  const detected = () => [...found.values()].map(entry => ({ route: entry.route, name: entry.name, path: entry.path, version: entry.version ?? null, signIn: entry.signIn, signedIn: entry.signedIn ?? null }))
  const customView = () => store().custom.map(agent => ({ ...agent, route: customRoute(agent.id) }))

  // One CLI's models: the first look starts that CLI, later ones read what it said.
  const localAgentModels = route => (servedRoutes().includes(route) ? adapter.probeModels(route) : Promise.resolve([]))

  async function localAgentsEndpoint(endpoint, body) {
    switch (endpoint) {
      case 'local-agents': {
        await scan()
        return freshList()
      }
      case 'local-agent-refresh': {
        adapter.dropModelCache()
        for (const entry of found.values()) delete entry.signedIn
        await scan()
        await rt.catalog?.({ fresh: true })
        return freshList()
      }
      case 'local-agent-models': {
        const models = await localAgentModels(String(body.route ?? ''))
        await rt.catalog?.({ fresh: true })
        return models
      }
      case 'local-agent-add': {
        const clean = validateCustom(body)
        await refreshSearchDirs()
        if (findExecutable(clean.command) === undefined && !clean.command.includes('/') && !clean.command.includes('\\')) {
          throw new Error(`No program named ${clean.command} was found`)
        }
        const entry = { id: `agent-${Date.now().toString(36)}`, ...clean }
        store().custom.push(entry)
        applyRoutes()
        await rt.save()
        return { ...entry, route: customRoute(entry.id) }
      }
      case 'local-agent-update': {
        const entry = store().custom.find(agent => agent.id === body.id)
        if (entry === undefined) throw new Error('Unknown agent')
        const clean = validateCustom({ name: body.name ?? entry.name, command: body.command ?? entry.command, args: body.args ?? entry.args })
        Object.assign(entry, clean)
        adapter.dropModelCache(customRoute(entry.id))
        await rt.save()
        return { ...entry, route: customRoute(entry.id) }
      }
      case 'local-agent-remove': {
        const at = store().custom.findIndex(agent => agent.id === body.id)
        if (at === -1) throw new Error('Unknown agent')
        store().custom.splice(at, 1)
        applyRoutes()
        await rt.save()
        return customView()
      }
      default:
        throw new Error(`Unknown endpoint ${endpoint}`)
    }
  }

  Object.assign(rt, {
    isLocalAgentRoute, isLocalAgentRef, engineOf, engineOfBot, localAgentOf, isLocalAgentSession,
    localAgentRoutes: allRoutes, localAgentsEndpoint, localAgentModels,
    engineNameOf: ref => (isLocalAgentRef(ref) ? adapter.providerInfo(splitRef(ref).provider).name : `the model ${ref}`),
    closeLocalAgentSession: (sessionId, reason) => adapter.closeSession(sessionId, reason),
    localAgentBadge: (ref) => {
      const provider = splitRef(ref)?.provider
      return provider !== undefined && isLocalAgentRoute(provider) ? provider : undefined
    },
  })
}
