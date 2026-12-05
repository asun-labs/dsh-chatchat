import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { SessionId } from '@deepseek-ai/dsh-session'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { fakeContext } from '../fake-ctx.js'
import { install } from '../../src/host/local-agents/index.js'
import { install as installResume } from '../../src/host/resume.js'
import { connectWorkerRuntime, stopRuntime } from '../../lib/core/dist/runtime/client.js'
import { pidAlive } from '../../lib/core/dist/home-lock.js'
import { SOURCE_KIND } from '../../src/host/constants.js'

const home = process.env.HOME, runtime = join(home, 'runtime', 'cli-worker')
const trace = join(home, 'cli.jsonl'), release = join(home, 'release'), bin = join(home, 'bin')
mkdirSync(bin)
const wrapper = join(bin, 'pi.mjs')
writeFileSync(wrapper, `process.env.CHATCHAT_TEST_TRACE=${JSON.stringify(trace)};process.env.CHATCHAT_TEST_RELEASE=${JSON.stringify(release)};await import(${JSON.stringify(new URL('./fake-pi.mjs', import.meta.url).href)})`)
const executable = join(bin, process.platform === 'win32' ? 'pi.cmd' : 'pi')
writeFileSync(executable, process.platform === 'win32' ? `@echo off\r\n"${process.execPath}" "${wrapper}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${wrapper}" "$@"\n`)
if (process.platform !== 'win32') chmodSync(executable, 0o755)
process.env.PATH = [bin, dirname(process.execPath), process.env.PATH].join(delimiter)
const rows = () => { try { return readFileSync(trace, 'utf8').trim().split('\n').map(JSON.parse) } catch { return [] } }
const until = async predicate => { const deadline = Date.now() + 10000; while (Date.now() < deadline) { if (await predicate()) return; await delay(20) } assert.fail('Host restart condition timed out') }
const hosts = []
const openHost = async () => {
  const root = new Context()
  await mountAgentLoopTestDependencies(root)
  await root.plugin(JsonlPersistence, { root: join(home, 'sessions'), compression: 'none' })
  await mountAgentLoopTestHarness(root)
  const agents = new Map(), events = [], pending = []
  const ctx = fakeContext({ services: { sessionProjections: root.sessionProjections } })
  Object.assign(ctx, { llm: root.llm, sessions: root.sessions })
  root.on('session/event', (session, event) => {
    events.push(event)
    for (const listener of ctx.listeners.get('session/event') ?? []) pending.push(Promise.resolve(listener(session, event)))
  })
  root.on('agent/created', async info => { await ctx.emitAsync('agent/created', info) })
  const bot = { id: '111', model: 'local-pi-cli/default', permission: 'danger-full-access' }
  const rt = { ctx, home, config: { localAgentRuntime: 'worker' }, state: { bots: { '111': bot } }, groupOwners: new Map(), teamTools: [],
    selfOf: () => '111', botOf: () => bot, roomOf: () => undefined, load: async () => {}, save: async () => {},
    resolveAgent: async id => agents.get(id), warn: (...args) => console.error(...args),
    chatOwners: new Map([['111', '111']]), live: new Map(), isBotSession: id => id === '111', chatOf: id => id, readOnly: () => undefined,
    deliver: async ({ toId, sessionId = toId, text, resumed, workerRequest, exchangeId }) => {
      agents.get(sessionId).followup(createUserMessage({ source: { kind: SOURCE_KIND, ...(resumed ? { resumed: true } : {}), ...(workerRequest ? { workerRequest } : {}), exchangeId }, content: [{ type: 'text', text }] }))
      await root.sessions.flush(agents.get(sessionId).session)
    },
  }
  install(rt)
  installResume(rt)
  const host = { root, ctx, rt, agents, events, pending, async close() { await root.fiber.dispose(); await ctx.dispose(); await Promise.all(pending) } }
  hosts.push(host)
  return host
}
let client, workerPid
try {
  const first = await openHost()
  const agent = await first.root.agentLoop.create(SessionId('111'), { provider: 'local-pi-cli', model: 'default' }, { cwd: home })
  first.agents.set('111', agent)
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'release-gated-input for 111' }] }))
  await until(() => rows().length === 1)
  client = await connectWorkerRuntime({ home: runtime }); workerPid = client.hello.pid
  const run = (await client.request('run.list')).runs[0]
  assert.equal(run.state, 'running')
  await first.close()
  assert(pidAlive(workerPid), 'closing native DSH must leave the owned CLI worker alive')
  assert.equal((await client.request('run.read', { runId: run.runId })).state, 'running')

  const next = await openHost()
  const handle = await next.root.agentLoop.resume(next.root, { resumeSessionId: SessionId('111'), agentOptions: { provider: 'local-pi-cli', model: 'default' } })
  const restored = handle.agent
  next.agents.set('111', restored)
  assert.equal(typeof next.rt.workerRequestForResume, 'function', 'restored worker calls need the original durable admission identity')
  const request = await next.rt.workerRequestForResume('111')
  assert(request)
  await until(() => next.events.some(event => event.type === 'user/message' && event.data.source?.workerRequest?.requestId === request.requestId))
  writeFileSync(release, 'continue')
  await restored.whenIdle()
  await Promise.all(next.pending)
  assert.equal(rows().length, 1, 'native recovery must not send a second CLI prompt')
  const replies = next.events.filter(event => event.type === 'assistant/message' && !event.data.interrupted)
  assert.equal(replies.length, 1)
  assert.equal(replies[0].data.message.source.replayState.response.runId, run.runId)
  assert(replies[0].data.message.content.some(block => block.text?.includes('for 111')))
  await until(async () => (await client.request('run.read', { runId: run.runId })).delivered)
  assert.equal(await next.rt.workerRequestForResume('111'), undefined)

  restored.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'hold-input until user stop' }] }))
  await until(() => rows().length === 2)
  restored.cancel({ kind: 'user' })
  await restored.whenIdle()
  await Promise.all(next.pending)
  assert.equal((await client.request('run.list')).runs.at(-1).state, 'cancelled')
  assert.equal(await next.rt.workerRequestForResume('111'), undefined, 'user-stopped work must not become a legacy recovery task')

  const legacy = await next.root.agentLoop.create(SessionId('legacy'), { provider: 'local-pi-cli', model: 'default' }, { cwd: home })
  next.agents.set('legacy', legacy)
  const old = await client.request('run.start', { requestId: 'legacy-without-host-admission', sessionId: 'legacy', provider: 'local-pi-cli', permission: 'danger-full-access',
    cwd: home, launch: { file: executable }, messages: [{ id: 'legacy-user', role: 'user', content: [{ type: 'text', text: 'Legacy CLI input' }] }],
  })
  await until(async () => (await client.request('run.read', { runId: old.runId })).state === 'completed')
  const beforeLegacyCheck = rows().length
  await assert.rejects(next.rt.workerRequestForResume('legacy'), error => error.code === 'WORKER_LEGACY_RESUME_REQUIRED')
  assert.equal(rows().length, beforeLegacyCheck, 'old invocations without host metadata must never be replayed to recover them')
  console.log('Native persisted DSH restart reconnects the original live CLI call without a second prompt')
} finally {
  writeFileSync(release, 'cleanup')
  await Promise.allSettled(hosts.map(host => host.close()))
  client?.disconnect()
  try { await stopRuntime({ home: runtime }) } catch {}
  if (workerPid) await until(() => !pidAlive(workerPid))
}
