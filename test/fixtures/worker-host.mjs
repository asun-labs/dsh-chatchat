import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, chmodSync } from 'node:fs'
import { join, dirname, delimiter } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { fakeContext } from '../fake-ctx.js'
import { install } from '../../src/host/local-agents/index.js'
import { WorkerAgentAdapter } from '../../src/host/local-agents/adapter.js'
import { connectWorkerRuntime, stopRuntime } from '../../lib/core/dist/runtime/client.js'
import { pidAlive } from '../../lib/core/dist/home-lock.js'

const home = process.env.HOME, bin = join(home, 'bin'), runtime = join(home, 'runtime', 'cli-worker')
mkdirSync(bin)
const executable = join(bin, process.platform === 'win32' ? 'pi.cmd' : 'pi')
const fixture = fileURLToPath(new URL('./fake-pi.mjs', import.meta.url))
writeFileSync(executable, process.platform === 'win32' ? `@echo off\r\n"${process.execPath}" "${fixture}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "$@"\n`)
if (process.platform !== 'win32') chmodSync(executable, 0o755)
process.env.PATH = [bin, dirname(process.execPath), process.env.PATH].join(delimiter)
const root = new Context()
await mountAgentLoopTestDependencies(root)
await mountAgentLoopTestHarness(root)
const bots = Object.fromEntries(['111', '222'].map(id => [id, { id, model: 'local-pi-cli/default', permission: 'danger-full-access' }]))
const events = [], pending = [], warnings = [], agents = new Map()
let permitFlush = false, flushes = 0, permitAdmission = false, admissionFlushes = 0, adapter, client, workerPid
const ctx = fakeContext({ services: { sessionProjections: root.sessionProjections } })
Object.assign(ctx, {
  llm: { registerAdapter(routes, value) { adapter = value; return root.llm.registerAdapter(routes, value) } },
  sessions: { async flush(session) {
    if (!permitAdmission && events.findLast(row => row.session === session)?.event.type === 'plugin:dsh-chatchat/worker-request') { admissionFlushes++; throw new Error('fixture admission persistence rejected') }
    if (!permitFlush && events.findLast(row => row.session === session)?.event.type === 'assistant/message') { flushes++; throw new Error('fixture persistence rejected') }
  } },
  sessionController: { inspect: () => { throw new Error('Legacy inspection is unavailable in the desktop Host') } },
})
root.on('session/event', (session, event) => {
  events.push({ session, event })
  for (const listener of ctx.listeners.get('session/event') ?? []) pending.push(Promise.resolve(listener(session, event)))
})
const rt = { ctx, config: { localAgentRuntime: 'worker' }, state: { bots, localAgents: { custom: [], sessions: { legacy: { cliSessionId: 'keep-old-handle' } } } }, home,
  groupOwners: new Map(), teamTools: [], selfOf: id => String(id).endsWith('222') ? '222' : '111', botOf: id => bots[id], roomOf: () => undefined,
  resolveAgent: async id => agents.get(id) ?? { session: { header: { cwd: home } } }, load: async () => {}, save: async () => {}, warn: (...args) => warnings.push(args),
}
const until = async check => { const end = Date.now() + 10000; while (Date.now() < end) { if (await check()) return; await delay(20) } assert.fail('Host worker condition timed out') }
try {
  install(rt)
  assert(adapter instanceof WorkerAgentAdapter)
  assert(adapter instanceof LlmAdapter)
  const admissionAgent = await root.agentLoop.create(SessionId('admission'), { provider: 'local-pi-cli', model: 'default' })
  agents.set('admission', admissionAgent)
  const admission = { kind: 'chatchat-worker-request', version: 1, requestId: 'a'.repeat(64), runtime: 'b'.repeat(64), scope: 'c'.repeat(64) }
  for (let attempt = 0; attempt < 2; attempt++) await assert.rejects(adapter.deps.admit('admission', admission), /fixture admission persistence rejected/)
  assert.equal(admissionFlushes, 2, 'retrying the same admission must retry its failed native flush')
  permitAdmission = true
  await adapter.deps.admit('admission', admission)
  assert.equal(events.filter(row => row.session === admissionAgent.session && row.event.type === 'plugin:dsh-chatchat/worker-request').length, 1)
  agents.delete('admission')
  for (const id of ['111', '222']) {
    const agent = await root.agentLoop.create(SessionId(id), { provider: 'local-pi-cli', model: 'default' })
    agents.set(id, agent)
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: `Private input for ${id}` }] }))
    await agent.whenIdle()
  }
  await Promise.all(pending.splice(0))
  client = await connectWorkerRuntime({ home: runtime }); workerPid = client.hello.pid
  const runs = (await client.request('run.list')).runs
  assert.equal(runs.length, 2)
  assert(runs.every(run => run.state === 'completed' && !run.delivered), 'failed native persistence must not acknowledge delivery')
  assert.equal(flushes, 2)
  const answers = events.filter(row => row.event.type === 'assistant/message')
  assert.equal(answers.length, 2)
  for (const { session, event } of answers) {
    assert.equal(event.data.message.source.replayState.response.sessionId, session.id)
    assert(event.data.message.content.some(block => block.text?.includes(`Private input for ${session.id}`)))
  }
  permitFlush = true
  for (const agent of agents.values()) await ctx.emitAsync('agent/created', { agent })
  assert((await client.request('run.list')).runs.every(run => run.delivered))
  assert.deepEqual(rt.state.localAgents.sessions, { legacy: { cliSessionId: 'keep-old-handle' } })
  assert.equal(warnings.length, 2)
  rt.config.integrated = true
  await assert.rejects(adapter.runtime(), error => error.code === 'bot/authentication-required')
  let identity = { accountId: 'A', epoch: 1 }
  ctx.provide('dshChatchatIdentity', { getSession: () => identity })
  const scope = await adapter.runtime()
  assert(!scope.home.includes('accountId'))
  identity = { accountId: 'B', epoch: 2 }
  assert.throws(scope.check, error => error.code === 'bot/identity-changed')
  assert.notEqual((await adapter.runtime()).home, scope.home)
  console.log('Real DSH AgentLoop: independent sessions, worker streams, native persisted receipt recovery, old handles and identity namespaces passed')
} finally {
  await root.fiber.dispose()
  await ctx.dispose()
  client?.disconnect()
  try { await stopRuntime({ home: runtime }) } catch {}
  if (workerPid) await until(() => !pidAlive(workerPid))
}
