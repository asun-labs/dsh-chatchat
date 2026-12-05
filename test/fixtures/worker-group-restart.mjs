import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { SessionId } from '@deepseek-ai/dsh-session'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { fakeContext } from '../fake-ctx.js'
import { createRuntime } from '../runtime-profile.mjs'
import { connectWorkerRuntime, stopRuntime } from '../../lib/core/dist/runtime/client.js'
import { pidAlive } from '../../lib/core/dist/home-lock.js'

const home = process.env.HOME, bin = join(home, 'bin'), trace = join(home, 'cli.jsonl'), release = join(home, 'release')
const runtime = join(home, 'runtime', 'cli-worker')
const parallel = process.env.CHATCHAT_TEST_PARALLEL === '1'
const releaseSecond = join(home, 'release-second')
mkdirSync(bin)
const wrapper = join(bin, 'pi.mjs')
writeFileSync(wrapper, `import{readFileSync}from'node:fs';const at=process.argv.indexOf('--append-system-prompt');const second=at!==-1&&readFileSync(process.argv[at+1],'utf8').includes('You are PI2, a Bot');process.env.CHATCHAT_TEST_TRACE=${JSON.stringify(trace)};process.env.CHATCHAT_TEST_RELEASE=second?${JSON.stringify(releaseSecond)}:${JSON.stringify(release)};process.env.CHATCHAT_TEST_RESULT=second?'PI2 finished original group task':'PI finished original group task';await import(${JSON.stringify(new URL('./fake-pi.mjs', import.meta.url).href)})`)
const executable = join(bin, process.platform === 'win32' ? 'pi.cmd' : 'pi')
writeFileSync(executable, process.platform === 'win32' ? `@echo off\r\n"${process.execPath}" "${wrapper}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${wrapper}" "$@"\n`)
if (process.platform !== 'win32') chmodSync(executable, 0o755)
process.env.PATH = [bin, dirname(process.execPath), process.env.PATH].join(delimiter)
const bots = {
  admin: { id: 'admin', name: 'Admin', model: 'fixture-dsh/default', instructions: 'You are Admin.', permission: 'danger-full-access', createdAt: 1 },
  pi: { id: 'pi', name: 'PI', model: 'local-pi-cli/default', instructions: 'You are PI.', permission: 'danger-full-access', createdAt: 1 },
}
if (parallel) bots.pi2 = { ...bots.pi, id: 'pi2', name: 'PI2', instructions: 'You are PI2.' }
writeFileSync(join(home, 'state.json'), JSON.stringify({ version: 1, mainBotIds: ['admin'], bots, workspaceId: 'w',
  rooms: { group: { id: 'group', name: 'Recovery group', members: Object.keys(bots), admin: 'admin', mode: 'admin', permission: 'danger-full-access', log: [], seq: 0, seen: {}, sessions: Object.fromEntries(Object.keys(bots).map(id => [id, `g-${id}`])) } },
  agents: {}, exchanges: [], exchangeTurns: {}, questions: {}, prefs: {}, revision: 0 }))
const rows = () => existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []
const until = async (check, label) => { const end = Date.now() + 15000; while (Date.now() < end) { if (await check()) return; await delay(20) } assert.fail(`Group recovery timed out: ${typeof label === 'function' ? label() : label}`) }
const hosts = [], calls = []
class AdminBackend extends LlmAdapter {
  async resolveModel(provider, id) { return { provider, id, name: id, inputModalities: ['text'], context: { contextWindow: 100000 } } }
  async *stream(options) {
    assert.equal(options.sessionId, 'g-admin', 'only the administrator uses the DSH backend')
    calls.push(options)
    const input = JSON.stringify(options.messages)
    const text = input.includes('PI finished original group task') ? 'Admin checked the recovered PI result.' : calls.length === 1 ? `@PI release-gated-input: finish the group task.${parallel ? ' @PI2 release-gated-input: check the other part.' : ''}` : '[PASS]'
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}
const providerOf = id => /^(g-)?pi2?$/.test(id) ? 'local-pi-cli' : 'fixture-dsh'
async function openHost(restoring = false) {
  const root = new Context()
  await mountAgentLoopTestDependencies(root)
  await root.plugin(JsonlPersistence, { root: join(home, 'sessions'), compression: 'none' })
  root.llm.registerAdapter(['fixture-dsh'], new AdminBackend())
  await mountAgentLoopTestHarness(root)
  const agents = new Map(), opening = new Map(), events = [], pending = [], warnings = []
  const getAgent = async id => {
    if (agents.has(id)) return agents.get(id)
    if (!opening.has(id)) opening.set(id, (async () => {
      const options = { provider: providerOf(id), model: 'default' }
      const agent = restoring ? (await root.agentLoop.resume(root, { resumeSessionId: SessionId(id), agentOptions: options })).agent
        : await root.agentLoop.create(SessionId(id), options, { cwd: home })
      agents.set(id, agent)
      return agent
    })())
    return opening.get(id)
  }
  const ctx = fakeContext({ services: { agents: root.agents, sessionProjections: root.sessionProjections } })
  Object.assign(ctx, {
    llm: root.llm, systemPrompt: root.systemPrompt, sessions: root.sessions,
    workspaceRegistry: { get: () => ({ id: 'w', path: home }), resolveByPath: async () => ({ id: 'w', path: home }), create: async () => ({ id: 'w', path: home }), archiveSession: async () => {}, list: () => [] },
    sessionController: { resolveAgent: async id => ({ agent: await getAgent(id) }), selectModel: async () => {}, page: async () => ({ records: [], hasMore: false }) },
    sessionTitle: { rename: async () => {} },
    logger: { info() {}, warn: (...args) => warnings.push(args) },
  })
  const on = ctx.on.bind(ctx)
  ctx.on = (name, handler, options) => name === 'llm/stream' ? root.on(name, handler, options) : on(name, handler, options)
  root.on('session/event', (session, event) => {
    events.push({ sessionId: String(session.id), event })
    for (const listener of ctx.listeners.get('session/event') ?? []) pending.push(Promise.resolve(listener(session, event)))
  })
  root.on('agent/created', info => ctx.emitAsync('agent/created', info))
  const rt = createRuntime(ctx, { home, localAgentRuntime: 'worker', memory: false })
  await rt.load()
  const host = { root, ctx, rt, events, pending, warnings, getAgent, async close() { await root.fiber.dispose(); await ctx.dispose(); await Promise.allSettled(pending) } }
  hosts.push(host)
  if (!restoring) for (const id of [...Object.keys(bots), ...Object.keys(bots).map(id => `g-${id}`), 'group']) await getAgent(id)
  return host
}
let client, workerPid
try {
  const first = await openHost()
  const group = await first.getAgent('group')
  group.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Delegate the group work and check the result.' }] }))
  await until(() => rows().length === (parallel ? 2 : 1), () => `member starts: ${JSON.stringify({ warnings: first.warnings, calls: calls.length, cli: rows().map(({ engine, pid }) => ({ engine, pid })), events: first.events.slice(-12).map(row => [row.sessionId, row.event.type]), room: first.rt.roomOf('group').log })}`)
  client = await connectWorkerRuntime({ home: runtime }); workerPid = client.hello.pid
  const original = (await client.request('run.list')).runs.find(run => run.sessionId === 'g-pi')
  assert.equal(original.state, 'running')
  if (parallel) assert.equal(JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')).rooms.group.callBatches.items[0].pending.length, 2, 'the original batch is saved before either CLI starts')
  await first.close()
  if (parallel) assert.equal(JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')).rooms.group.callBatches.items[0].pending.length, 2, 'Host disposal retains the pending batch')
  assert(pidAlive(workerPid))
  assert.equal((await client.request('run.read', { runId: original.runId })).state, 'running', 'disposing the group relay must detach its member, not cancel that worker')
  writeFileSync(release, 'continue')
  await until(async () => (await client.request('run.read', { runId: original.runId })).state === 'completed', 'member finishes without Host')
  const next = await openHost(true)
  if (parallel) {
    await until(async () => (await client.request('run.read', { runId: original.runId })).delivered, 'first recovered member is durable')
    await (await next.getAgent('group')).whenIdle()
    await delay(100)
    assert.equal(calls.length, 1, 'the caller must wait for all members of its original parallel batch after restart')
    writeFileSync(releaseSecond, 'continue')
  }
  await until(() => next.rt.roomOf('group').log.some(line => line.text === 'Admin checked the recovered PI result.'), `admin receives result: ${JSON.stringify(next.warnings)}`)
  assert.equal(rows().length, parallel ? 2 : 1, 'recovering the member must not execute its CLI prompt twice')
  assert.equal(next.rt.roomOf('group').log.filter(line => line.text === 'PI finished original group task').length, 1)
  if (parallel) {
    assert.equal(calls.length, 2, 'the administrator answers once after both original members finish')
    assert(calls.at(-1).messages.some(message => JSON.stringify(message).includes('PI2 finished original group task')))
    await next.rt.save()
    assert.equal(JSON.parse(readFileSync(join(home, 'state.json'), 'utf8')).rooms.group.callBatches, undefined, 'a completed batch leaves no stale saved barrier')
  }
  assert(calls.at(-1).messages.some(message => JSON.stringify(message).includes('PI finished original group task')))
  await until(async () => (await client.request('run.read', { runId: original.runId })).delivered, 'native answer is durable')
  assert(next.events.some(({ sessionId, event }) => sessionId === 'g-pi' && event.type === 'assistant/message' && event.data.message.source?.replayState?.response?.runId === original.runId))
  console.log('Native group shutdown preserves the member call; restored member result reaches its administrator without re-execution')
} finally {
  writeFileSync(release, 'cleanup')
  writeFileSync(releaseSecond, 'cleanup')
  await Promise.allSettled(hosts.map(host => host.close()))
  client?.disconnect()
  try { await stopRuntime({ home: runtime }) } catch {}
  if (workerPid) await until(() => !pidAlive(workerPid), 'owned worker stops')
}
