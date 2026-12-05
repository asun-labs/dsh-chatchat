import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { install, turnOf } from '../src/host/resume.js'
import { fakeContext } from '../test/fake-ctx.js'

const until = async check => { const deadline = Date.now() + 5000; while (!check() && Date.now() < deadline) await new Promise(resolve => setImmediate(resolve)); assert.ok(check(), 'Recovery did not settle') }
const note = exchangeId => ({ at: 1, args: { toId: 'bot', sessionId: 'member', role: 'room', roomId: 'room', exchangeId, text: 'A group greeting' } })
const source = exchangeId => ({ kind: 'bot', role: 'room', roomId: 'room', exchangeId })
const runtime = (ctx, home, overrides = {}) => ({
  ctx, home, load: async () => {}, readOnly: () => undefined,
  botOf: id => id === 'bot' ? { id } : undefined, chatOf: () => 'member', isBotSession: id => id === 'member',
  roomOf: () => ({ id: 'room', sessions: { bot: 'member' } }), groupOwners: new Map([['member', { botId: 'bot', roomId: 'room' }]]), chatOwners: new Map(), live: new Map(),
  warn() {}, ...overrides,
})

test('actual native model-admission failure settles only its claimed delivery before user/message', async () => {
  const home = mkdtempSync(join(tmpdir(), 'chatchat-native-admission-')), root = new Context(), events = []
  try {
    await mountAgentLoopTestDependencies(root)
    await mountAgentLoopTestHarness(root)
    const agent = await root.agentLoop.create(SessionId('member'), {}, { cwd: home })
    root.on('session/event', (session, event) => { if (session === agent.session) events.push(event) })
    const rt = runtime(root, home, {
      deliver: async args => agent.followup(createUserMessage({ source: source(args.exchangeId), content: [{ type: 'text', text: args.text }] })),
      resolveAgent: async () => agent,
    })
    install(rt)
    await rt.deliver({ ...note('early-failure').args })
    await agent.whenIdle()
    assert(events.some(v => v.type === 'turn/end' && v.data.reason.kind === 'error'))
    assert(!events.some(v => v.type === 'user/message'), 'this case must fail before a projected message exists')
    assert.deepEqual(rt.unreadOf('member'), [], 'native claim notification must be wired through the host adapter')
    await until(() => { try { return JSON.parse(readFileSync(join(home, 'inflight.json'), 'utf8')).queued.member === undefined } catch { return false } })
    assert.equal(turnOf(events, 'early-failure')?.reason.kind, 'error', 'the raw native splice history must also explain this claim')
  } finally { await root.fiber.dispose(); await rm(home, { recursive: true, force: true }) }
})

test('legacy queued claims use a cancellable cold observation without opening or waking the session', async t => {
  const nativeEvents = [
    { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, inserted: [{ id: 'original', source: source('early-failure') }] } },
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'agent/inbox/spliced', data: { target: 'next-turn', start: 0, removedCount: 1, inserted: [] } },
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error: { code: 'UNKNOWN', message: 'No model configured' } } } },
  ]
  const home = mkdtempSync(join(tmpdir(), 'chatchat-cold-admission-')), disposed = [], observed = [], sends = []
  writeFileSync(join(home, 'inflight.json'), JSON.stringify({ turns: {}, queued: { member: [note('early-failure'), note('fresh')] } }))
  const ctx = fakeContext({ services: { sessionQuery: {
    observeSession: async (id, options) => { observed.push({ id, options }); return { events: nativeEvents, [Symbol.dispose]: () => disposed.push(id) } },
  } } })
  ctx.sessionController = { inspect() { throw Error('Legacy controller inspection must not be used') } }
  const rt = runtime(ctx, home, { deliver: async args => sends.push(args), resolveAgent: async () => ({ inbox: { nextTurn: [], nextStep: [] } }) })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  try {
    install(rt)
    t.mock.timers.tick(3000)
    await until(() => sends.some(v => v.exchangeId === 'fresh'))
    assert.deepEqual(sends.map(v => v.exchangeId), ['fresh'])
    assert.equal(observed.length, 1)
    assert.equal(observed[0].id, 'member')
    assert(observed[0].options.signal instanceof AbortSignal)
    assert.equal(observed[0].options.projectionMode, 'none')
    assert.deepEqual(disposed, ['member'])
    assert.deepEqual(rt.unreadOf('member').map(v => v.exchangeId), ['fresh'])
  } finally { await ctx.dispose(); t.mock.timers.reset(); await rm(home, { recursive: true, force: true }) }
})
