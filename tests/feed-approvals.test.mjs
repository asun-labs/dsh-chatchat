import assert from 'node:assert/strict'
import { test } from 'node:test'
import { install as installApprovals } from '../src/core/approvals.js'
import { install as installFeed } from '../src/host/feed.js'
import { fakeContext } from '../test/fake-ctx.js'

function fixture(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const ctx = fakeContext()
  const rt = {
    ctx, config: {}, state: { revision: 0, exchangeTurns: {} },
    chatOwners: new Map([['private-session', 'bot']]),
    groupOwners: new Map([['member-session', { botId: 'bot', roomId: 'room' }]]),
    onSaved: () => () => {}, selfOf: () => 'bot', warn() {},
  }
  let approval, subscriptions = 0
  installApprovals(rt, {
    onRequest: listener => { approval = listener },
    effect: setup => ctx.effect(setup),
  })
  const subscribe = rt.onApproval
  rt.onApproval = listener => {
    subscriptions++
    const off = subscribe(listener)
    return () => { subscriptions--; off() }
  }
  installFeed(rt)
  t.after(() => ctx.dispose())
  return {
    rt, ctx, subscriptions: () => subscriptions,
    open(sessionId = 'private-session') {
      const native = Promise.withResolvers()
      const result = approval({ agent: { session: { id: sessionId } }, toolName: 'fixture-check' }, () => native.promise)
      const id = rt.approvalsView().at(-1).id
      return { id, result }
    },
  }
}

test('actual private and group approval open/settled notify live without status, tool or save events', async t => {
  const f = fixture(t), events = []
  f.rt.onFeed(event => events.push(event))
  for (const session of ['private-session', 'member-session']) {
    const pending = f.open(session)
    t.mock.timers.tick(149)
    assert.deepEqual(events, [])
    t.mock.timers.tick(1)
    assert.deepEqual(events.splice(0), [{ event: 'live', data: {} }])
    f.rt.answerApproval(pending.id, 'allow')
    assert.equal(await pending.result, 'allowed-once')
    t.mock.timers.tick(150)
    assert.deepEqual(events.splice(0), [{ event: 'live', data: {} }])
  }
})

test('approval bursts use the existing live throttle and idle events are not replayed to later subscribers', async t => {
  const f = fixture(t), events = []
  const idle = f.open()
  t.mock.timers.tick(1000)
  const off = f.rt.onFeed(event => events.push(event))
  t.mock.timers.tick(1000)
  assert.deepEqual(events, [])
  f.rt.answerApproval(idle.id, 'reject')
  assert.equal(await idle.result, 'rejected')
  const pending = f.open('member-session')
  f.rt.answerApproval(pending.id, 'allow')
  assert.equal(await pending.result, 'allowed-once')
  t.mock.timers.tick(150)
  assert.deepEqual(events, [{ event: 'live', data: {} }])
  off()
  const detached = f.open()
  f.rt.answerApproval(detached.id, 'reject')
  assert.equal(await detached.result, 'rejected')
  t.mock.timers.tick(150)
  assert.equal(events.length, 1)
})

test('feed disposal unregisters approval notifications and cancels a queued live notification', async t => {
  const f = fixture(t), events = []
  f.rt.onFeed(event => events.push(event))
  const pending = f.open()
  assert.equal(f.subscriptions(), 1)
  await f.ctx.dispose()
  assert.equal(await pending.result, 'cancelled')
  assert.equal(f.subscriptions(), 0)
  t.mock.timers.tick(1000)
  assert.deepEqual(events, [])
})
