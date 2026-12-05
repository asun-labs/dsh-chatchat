import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { install } from '../src/host/handover.js'

const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
function fixture(t, native = {}) {
  const disposers = [], listeners = new Map(), agents = [], sessions = [], calls = []
  let initiator
  const services = { agents: { list: () => [...agents], currentInitiator: () => initiator }, sessions: { list: () => [...sessions], flush: async session => { calls.push(['flush', session]); return true } } }
  Object.assign(services, native)
  const rt = {
    ctx: { sessionController: { prompt: async () => calls.push(['prompt']), create: async () => {}, fork: async () => {}, resolveAgent: async () => {} },
      inject: (keys, callback) => { if (keys.every(key => services[key])) callback(rt.ctx) },
      get: key => services[key], provide: (key, value) => { services[key] = value },
      effect(operation) { const dispose = operation(); if (dispose) disposers.push(dispose) },
      on: (event, listener) => { listeners.set(event, listener) },
    },
    createBot: async () => calls.push(['bot']), createRoom: async () => {}, sendUser: async () => rt.ctx.sessionController.prompt(),
    home: 'fixture-team-home', readOnly: () => undefined, flushState: async () => calls.push(['state-flush']), roomProgress: new Map(), roomWaiters: new Map(),
  }
  install(rt)
  assert.equal(rt.handover.protocolVersion, 1)
  assert.equal(rt.handover.status().home, rt.home)
  t.after(() => { for (const dispose of disposers.reverse()) dispose() })
  return { rt, calls, agents, sessions, services, listeners, internal: value => { initiator = value } }
}

test('drain rejects new UI/IM prompts and Bot creation, preserves admitted asynchronous work and can resume', async t => {
  const { rt, calls } = fixture(t), entered = deferred(), release = deferred()
  const running = rt.handover.run(async () => { entered.resolve(); await release.promise; await rt.createBot() })
  await entered.promise
  const drain = rt.handover.begin()
  assert.equal(rt.handover.begin().id, drain.id)
  await assert.rejects(rt.ctx.sessionController.prompt(), { code: 'bot/draining' })
  await assert.rejects(rt.sendUser(), { code: 'bot/draining' })
  await assert.rejects(rt.createBot(), { code: 'bot/draining' })
  assert.equal(rt.handover.status().admissions, 1)
  release.resolve(); await running
  assert.deepEqual(calls, [['bot']])
  assert.throws(() => rt.handover.resume('stale'), { code: 'bot/stale' })
  rt.handover.resume(drain.id)
  await rt.ctx.sessionController.prompt()
  assert.equal(calls.at(-1)[0], 'prompt')
})

test('inherited group work and approval continuations finish before maintenance, native flush and Host release', async t => {
  const { rt, agents, sessions, calls, internal } = fixture(t), idle = deferred()
  const agent = { status: 'idle', whenIdle: () => idle.promise }
  agents.push(agent); sessions.push('native-session')
  const { id } = rt.handover.begin()
  internal(agent); await rt.createBot(); internal(undefined)
  let closed = false
  const finish = rt.handover.finish(id, async () => { calls.push(['close']); closed = true })
  await Promise.resolve(); await Promise.resolve()
  assert.equal(closed, false, 'native maintenance may report idle before whenIdle settles')
  await rt.handover.run(async () => calls.push(['approval-answer']), true)
  idle.resolve()
  assert.equal((await finish).phase, 'closed')
  assert.equal(closed, true)
  assert(calls.findIndex(row => row[0] === 'flush') > calls.findIndex(row => row[0] === 'approval-answer'))
  assert.equal(calls.at(-1)[0], 'state-flush', 'teardown writes must also be durable before acknowledging handover')
  await assert.rejects(rt.ctx.sessionController.prompt(), { code: 'bot/draining' })
})

test('cancelling a waiting handover leaves native work alive and stale completion cannot close a later drain', async t => {
  const { rt, agents } = fixture(t), idle = deferred()
  agents.push({ status: 'running', whenIdle: () => idle.promise })
  const first = rt.handover.begin()
  let closes = 0
  const pending = rt.handover.finish(first.id, async () => { closes++ })
  rt.handover.resume(first.id)
  const second = rt.handover.begin()
  await assert.rejects(pending, { code: 'bot/drain-cancelled' })
  idle.resolve()
  await Promise.resolve()
  assert.equal(closes, 0)
  assert.equal(rt.handover.status().id, second.id)
  rt.handover.resume(second.id)
})

test('failed durability refuses release, permits explicit retry, and read-only state cannot hand over', async t => {
  const { rt, services } = fixture(t)
  rt.readOnly = () => 'other owner'
  assert.throws(() => rt.handover.begin(), { code: 'bot/read-only' })
  rt.readOnly = () => undefined
  const { id } = rt.handover.begin()
  let closes = 0
  rt.flushState = async () => { throw new Error('disk fixture') }
  await assert.rejects(rt.handover.finish(id, async () => { closes++ }), /disk fixture/)
  assert.equal(closes, 0)
  assert.equal(rt.handover.status().phase, 'draining')
  rt.flushState = async () => {}
  services.sessions.list = () => []
  await rt.handover.finish(id, async () => { closes++ })
  assert.equal(closes, 1)
})

test('an Agent admitted during a native flush is drained before release', async t => {
  const { rt, agents, sessions, services, listeners } = fixture(t), started = deferred(), idle = deferred()
  sessions.push('session')
  let flushes = 0, closes = 0
  services.sessions.flush = async () => {
    if (flushes++ === 0) {
      agents.push({ status: 'idle', whenIdle: () => idle.promise })
      listeners.get('session/event')()
      started.resolve()
    }
    return true
  }
  const { id } = rt.handover.begin()
  const pending = rt.handover.finish(id, async () => { closes++ })
  await started.promise
  assert.equal(closes, 0)
  idle.resolve()
  await pending
  assert.equal(closes, 1)
  assert(flushes >= 2)
})

test('missing native durability and a teardown write failure cannot acknowledge a successful handover', async t => {
  const { rt, sessions, services } = fixture(t)
  sessions.push('session')
  services.sessions.flush = async () => false
  const { id } = rt.handover.begin()
  let closed = false
  await assert.rejects(rt.handover.finish(id, async () => { closed = true }), /did not acknowledge/)
  assert.equal(closed, false)
  services.sessions.flush = async () => true
  await assert.rejects(rt.handover.finish(id, async () => {
    closed = true
    rt.flushState = async () => { throw new Error('late disk failure') }
  }), /late disk failure/)
  assert.equal(closed, true)
  assert.equal(rt.handover.status().phase, 'failed')
  assert.throws(() => rt.handover.resume(id), { code: 'bot/stale' })
})

test('native remote create/fork cannot start new work and a detached stale admission cannot bypass drain', async t => {
  const { rt } = fixture(t)
  const later = deferred()
  let retained
  await rt.handover.run(() => { retained = later.promise.then(() => rt.createBot()) })
  const { id } = rt.handover.begin()
  rt.ctx.sessionController.ctx = { invocation: { principal: { kind: 'owner' } } }
  await assert.rejects(rt.ctx.sessionController.create(), { code: 'bot/draining' })
  await assert.rejects(rt.ctx.sessionController.fork(), { code: 'bot/draining' })
  later.resolve()
  await assert.rejects(retained, { code: 'bot/draining' })
  rt.ctx.sessionController.ctx.invocation = undefined
  await rt.ctx.sessionController.create()
  const unbound = rt.ctx.sessionController.create
  await unbound()
  rt.handover.resume(id)
})


test('owned native Jobs block release even though list without caller and Agent idle are empty', async t => {
  const { rt, agents, services } = fixture(t)
  agents.push({ id: 'owner', status: 'idle', whenIdle: async () => {} })
  let jobs = [{ id: 'owned-job', owner: 'owner', status: 'running', label: 'private command' }]
  services.jobs = { list: caller => jobs.filter(job => job.owner === caller) }
  const { id } = rt.handover.begin()
  assert.deepEqual(rt.handover.status().resources, [{ kind: 'job', id: 'owned-job', sessionId: 'owner' }])
  let closed = false
  const pending = rt.handover.finish(id, async () => { closed = true })
  void pending.catch(() => {})
  await delay(130)
  assert.equal(closed, false)
  rt.handover.resume(id)
  await assert.rejects(pending, { code: 'bot/drain-cancelled' })
  assert.equal(jobs.length, 1, 'cancelling a drain must leave the original producer untouched')
  const next = rt.handover.begin()
  const finished = rt.handover.finish(next.id, async () => { closed = true })
  jobs = []
  await finished
  assert.equal(closed, true)
})

test('pending Agent PTY allocation and retained native user terminals require explicit release', async t => {
  const { rt, agents, services } = fixture(t)
  const agent = { id: 'owner', status: 'idle', whenIdle: async () => {} }
  agents.push(agent)
  let allocating = true, retained = [{ id: 'web-terminal', state: 'exited' }]
  services.terminals = { hasOwnerActivity: owner => owner === agent && allocating }
  services.terminalController = { list: id => id === 'old-session' ? retained : [] }
  services.workspaceRegistry = { list: () => [{ sessionIds: ['old-session'] }], archivedSessionIds: [] }
  const { id } = rt.handover.begin()
  assert.deepEqual(rt.handover.status().resources, [
    { kind: 'agent-terminal', sessionId: 'owner' },
    { kind: 'terminal', id: 'web-terminal', sessionId: 'old-session' },
  ])
  let closed = false
  const pending = rt.handover.finish(id, async () => { closed = true })
  void pending.catch(() => {})
  allocating = false
  await delay(130)
  assert.equal(closed, false, 'idle/exited shell screens are not permission to discard a terminal')
  retained = []
  await pending
  assert.equal(closed, true)
})

test('a Job admitted during persistence flush is observed before Host teardown', async t => {
  const { rt, agents, sessions, services } = fixture(t), flushed = deferred()
  agents.push({ id: 'owner', status: 'idle', whenIdle: async () => {} })
  sessions.push({ header: { id: 'owner' } })
  let jobs = [], count = 0, closed = false
  services.jobs = { list: caller => caller === 'owner' ? jobs : [] }
  services.sessions.flush = async () => {
    if (!count++) { jobs = [{ id: 'late-job', owner: 'owner', status: 'stopping' }]; flushed.resolve() }
    return true
  }
  const { id } = rt.handover.begin()
  const pending = rt.handover.finish(id, async () => { closed = true })
  void pending.catch(() => {})
  await flushed.promise
  await delay(130)
  assert.equal(closed, false)
  jobs = []
  await pending
  assert.equal(closed, true)
})

test('unavailable resource inspectors refuse begin without leaving a hidden drain', t => {
  const { rt, services } = fixture(t)
  services.jobs = {}
  assert.throws(() => rt.handover.begin(), { code: 'bot/unavailable' })
  assert.equal(rt.handover.status().phase, 'accepting')
})


test('native Job admission stays synchronous and terminal gates preserve continuations and teardown', async t => {
  let starts = 0, opens = 0
  const jobs = { list: () => [], start() { starts++; return 'synchronous-id' } }
  const terminals = { hasOwnerActivity: () => false, async spawn() { opens++; return 'pty' } }
  const controller = { list: () => [], async create() { opens++; return 'web' }, async openForAgent() { opens++; return 'panel' } }
  const original = jobs.start
  const { rt, internal } = fixture(t, { jobs, terminals, terminalController: controller })
  assert.equal(jobs.start(), 'synchronous-id')
  assert.equal(await terminals.spawn(), 'pty')
  const { id } = rt.handover.begin()
  assert.throws(() => jobs.start(), { code: 'bot/draining' })
  await assert.rejects(terminals.spawn(), { code: 'bot/draining' })
  await assert.rejects(controller.create(), { code: 'bot/draining' })
  await assert.rejects(controller.openForAgent(), { code: 'bot/draining' })
  assert.equal(starts, 1); assert.equal(opens, 1)
  internal({ id: 'existing-agent' })
  assert.equal(jobs.start(), 'synchronous-id')
  await controller.openForAgent()
  internal(undefined)
  rt.handover.resume(id)
  assert.equal(jobs.start(), 'synchronous-id')
  t.after(() => assert.equal(jobs.start, original, 'effect disposal restores the original native method'))
})


test('global Jobs are deduplicated across owner views and archived terminal owners remain visible', t => {
  const { rt, agents, services } = fixture(t)
  agents.push({ id: 'owner', status: 'idle', whenIdle: async () => {} })
  const global = { id: 'global', status: 'stopping' }, owned = { id: 'owned', owner: 'owner', status: 'running' }
  services.jobs = { list: caller => caller === 'owner' ? [global, owned] : [global] }
  services.workspaceRegistry = { list: () => [], archivedSessionIds: ['archived'] }
  services.terminalController = { list: id => id === 'archived' ? [{ id: 'retained-failure', state: 'failed' }] : [] }
  const { id } = rt.handover.begin()
  assert.deepEqual(rt.handover.status().resources, [
    { kind: 'job', id: 'global', sessionId: null },
    { kind: 'job', id: 'owned', sessionId: 'owner' },
    { kind: 'terminal', id: 'retained-failure', sessionId: 'archived' },
  ])
  rt.handover.resume(id)
  services.jobs.list = () => { throw new Error('accepting state must not scan resources') }
  assert.deepEqual(rt.handover.status().resources, [])
})
