import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs'
import { join, dirname, delimiter } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { fakeContext } from '../fake-ctx.js'
import { createRuntime } from '../runtime-profile.mjs'
import { connectWorkerRuntime, stopRuntime } from '../../lib/core/dist/runtime/client.js'
import { pidAlive } from '../../lib/core/dist/home-lock.js'
import { setTimeout as delay } from 'node:timers/promises'

const home = process.env.HOME
const worker = process.env.CHATCHAT_TEST_WORKER === '1'
const workerHome = join(home, 'runtime', 'cli-worker')
let workerClient, workerPid
const bin = join(home, 'bin'), trace = join(home, 'cli.jsonl')
mkdirSync(bin, { recursive: true })
const clis = { codex: ['local-codex-cli', 'fake-codex'], claude: ['local-claude-code', 'fake-claude'], pi: ['local-pi-cli', 'fake-pi'] }
for (const [name, [, fixture]] of Object.entries(clis)) {
  const wrapper = join(bin, `${name}.mjs`)
  writeFileSync(wrapper, `process.env.CHATCHAT_TEST_TRACE = ${JSON.stringify(trace)}\nprocess.env.CHATCHAT_TEST_RESULT = ${JSON.stringify(name + '-result')}\nawait import(${JSON.stringify(new URL(`./${fixture}.mjs`, import.meta.url).href)})\n`)
  const executable = join(bin, process.platform === 'win32' ? `${name}.cmd` : name)
  writeFileSync(executable, process.platform === 'win32'
    ? `@echo off\r\n"${process.execPath}" "${wrapper}" %*\r\n`
    : `#!/bin/sh\nexec "${process.execPath}" "${wrapper}" "$@"\n`)
  if (process.platform !== 'win32') chmodSync(executable, 0o755)
}
process.env.PATH = [bin, dirname(process.execPath), process.env.PATH].join(delimiter)
const bots = Object.fromEntries(['dsh', ...Object.keys(clis)].map(id => [id, {
  id, name: id.toUpperCase(), role: `You are ${id}. Keep your own identity.`, sessionId: id, createdAt: 1,
  model: `${clis[id]?.[0] ?? 'fixture-dsh'}/default`, permission: 'danger-full-access',
}]))
const room = { id: 'mixed', name: 'Mixed engines', named: true, members: Object.keys(bots), admin: 'dsh', mode: 'everyone',
  permission: 'danger-full-access', log: [], seq: 0, seen: {}, sessions: Object.fromEntries(Object.keys(bots).map(id => [id, `g-${id}`])) }
writeFileSync(join(home, 'state.json'), JSON.stringify({ version: 1, mainBotIds: ['dsh'], bots, rooms: { mixed: room },
  agents: {}, exchanges: [], exchangeTurns: {}, questions: {}, prefs: {}, revision: 0 }))
const root = new Context()
await mountAgentLoopTestDependencies(root)
const dshCalls = []
let delegate = false
class DshBackend extends LlmAdapter {
  async resolveModel(provider, id) { return { provider, id, name: id, inputModalities: ['text'], context: { contextWindow: 100000 } } }
  async *stream(options) {
    assert(['dsh', 'g-dsh'].includes(options.sessionId), 'CLI Bots must never fall back to the DSH backend')
    dshCalls.push(options)
    const text = delegate ? '@CODEX please build. @CLAUDE please review. @PI please check.' : 'dsh-result'
    delegate = false
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}
root.llm.registerAdapter(['fixture-dsh'], new DshBackend())
await mountAgentLoopTestHarness(root)
const agents = new Map()
const ctx = fakeContext({ services: { agents: root.agents, sessionProjections: root.sessionProjections } })
Object.assign(ctx, {
  llm: root.llm,
  systemPrompt: root.systemPrompt,
  workspaceRegistry: { get: () => undefined, resolveByPath: async () => undefined, create: async path => ({ id: 'w', path }), archiveSession: async () => {}, list: () => [] },
  sessionController: { resolveAgent: async id => ({ agent: agents.get(id) }), selectModel: async () => {},
    page: async () => ({ records: [], hasMore: false }), inspect: async () => ({ events: [] }) },
  sessionTitle: { rename: async () => {} }, sessions: { flush: async () => {}, messageProjections: [] },
})
// Keep real middleware and native lifecycle events; only host persistence and UI ports are fixtures.
const on = ctx.on.bind(ctx)
ctx.on = (name, listener, options) => name === 'llm/stream' ? root.on(name, listener, options) : on(name, listener, options)
root.on('session/event', (session, event) => {
  for (const listener of ctx.listeners.get('session/event') ?? []) if (listener.length >= 2) listener(session, event)
})
const rt = createRuntime(ctx, { home, ...(worker ? { localAgentRuntime: 'worker' } : {}) })
try {
  await rt.load()
  for (const bot of Object.values(bots)) for (const id of [bot.id, `g-${bot.id}`]) {
    const provider = bot.model.split('/')[0]
    const agent = await root.agentLoop.create(SessionId(id), { provider, model: 'default' })
    agents.set(id, agent)
  }
  const relay = rt.teamTools.find(tool => tool.name === 'group_relay')
  const round = async text => {
    rt.roomInbox.set('mixed', [{ text }])
    return JSON.parse(await relay.execute({}, { agent: { id: 'mixed' }, callId: `round:${text}`, signal: AbortSignal.timeout(15000) }))
  }
  const result = await round('Report your own result in order')
  assert.deepEqual(result.replies.map(r => [r.name, r.text]), Object.keys(bots).map(id => [id.toUpperCase(), `${id}-result`]))
  const traces = () => readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  const first = traces()
  assert.equal(first.length, 3)
  for (const [index, name] of Object.keys(clis).entries()) {
    const call = first.find(call => call.engine === name)
    const instructions = name === 'pi' ? call.system : name === 'claude' ? call.args.join(' ') : JSON.stringify(call.params)
    assert(instructions.includes(`You are ${name.toUpperCase()}, a Bot`), `${name} must receive its own native identity section`)
    assert(!instructions.includes('You are DSH, a Bot'), `${name} must not receive the main Bot identity`)
    assert(call.text.includes('dsh-result'))
    for (const earlier of Object.keys(clis).slice(0, index)) assert(call.text.includes(`${earlier}-result`))
  }
  for (const bot of Object.values(bots)) {
    const agent = agents.get(bot.id)
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: `Private question for ${bot.name}` }] }))
    await agent.whenIdle()
  }
  let records = rt.state.localAgents.sessions
  if (worker) {
    assert.deepEqual(records, {}, 'worker execution must not rewrite embedded handles')
    workerClient = await connectWorkerRuntime({ home: workerHome }); workerPid = workerClient.hello.pid
    const runs = (await workerClient.request('run.list')).runs
    records = Object.fromEntries(await Promise.all(runs.map(async run => [run.sessionId, (await workerClient.request('run.read', { runId: run.runId })).nativeSession])))
  }
  for (const name of Object.keys(clis)) {
    assert.equal(records[name].route, clis[name][0])
    assert.equal(records[`g-${name}`].route, clis[name][0])
    assert.notDeepEqual([records[name].cliSessionId, records[name].workerProcess?.pid], [records[`g-${name}`].cliSessionId, records[`g-${name}`].workerProcess?.pid], 'private and group CLI conversations must stay separate')
    const calls = traces().filter(call => call.engine === name)
    assert.equal(calls.length, 2)
    // Codex multiplexes distinct threads through one app-server; Claude/Pi use one process per session.
    assert.equal(new Set(calls.map(call => call.pid)).size, name === 'codex' && !worker ? 1 : 2)
    assert(!calls[1].text.includes('Report your own result in order'))
  }
  const again = await round('Report again without changing identity')
  assert.deepEqual(again.replies.map(r => r.text), Object.keys(bots).map(id => `${id}-result`))
  assert.equal(dshCalls.length, 3)
  assert.equal(rt.roomWaiters.size, 0)
  assert.equal(rt.roomProgress.size, 0)
  rt.state.rooms.mixed.mode = 'admin'
  delegate = true
  const led = await round('Delegate one task to each other engine')
  for (const name of Object.keys(clis)) assert(led.replies.some(reply => reply.name === name.toUpperCase() && reply.text === `${name}-result`))
  assert.equal(led.replies.at(-1).name, 'DSH', 'the admin must receive the callees’ results and answer again')
  assert.equal(led.replies.at(-1).text, 'dsh-result')
  assert.equal(rt.roomWaiters.size, 0)
  assert.equal(rt.roomProgress.size, 0)
  console.log('Real DSH loops: four-engine ordered group, result handoff, repeat round and private/group CLI isolation passed')
} finally {
  await root.fiber.dispose()
  await ctx.dispose()
  workerClient?.disconnect()
  if (worker) {
    try { await stopRuntime({ home: workerHome }) } catch {}
    const end = Date.now() + 10000
    while (workerPid && pidAlive(workerPid) && Date.now() < end) await delay(20)
    assert(!workerPid || !pidAlive(workerPid))
  }
}
