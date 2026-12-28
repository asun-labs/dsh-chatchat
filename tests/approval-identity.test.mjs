import assert from 'node:assert/strict'
import { test } from 'node:test'
import { install } from '../src/host/approvals.js'
import { fakeContext } from '../test/fake-ctx.js'
import { Context } from '@deepseek-ai/cordis'
import * as sessionApi from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { desktopRequire } from './test-environment.mjs'

const SessionStore = sessionApi.default ?? (await import('@deepseek-ai/dsh-session-store')).default
const { ApprovalService } = desktopRequire('@deepseek-ai/dsh-user-approval')

function harness(config = {}) {
  let current = { accountId: 'account-a', epoch: 1 }
  const services = { hostIdentity: { getSession: () => current } }
  const ctx = fakeContext({ services })
  const rt = { ctx, config: { integrated: true, identityService: 'hostIdentity', ...config }, groupOwners: new Map(), chatOwners: new Map([['session', 'bot']]), warn() {} }
  install(rt)
  const request = ctx.listeners.get('approval/request')[0]
  return { rt, ctx, services, setSession(value) { current = value }, open() {
    const native = Promise.withResolvers(), signal = new AbortController().signal
    const input = { agent: { session: { id: 'session' } }, toolName: 'write', signal }
    const result = request(input, () => native.promise)
    return { native, result, id: rt.approvalsView()[0].id }
  } }
}

test('the DSH approval identity survives its admitting RPC and refuses a later Native allow after relogin', async () => {
  const h = harness()
  let pending
  await h.rt.identityBoundary.run(async () => { pending = h.open() })
  h.setSession({ accountId: 'account-a', epoch: 2 })
  pending.native.resolve('allowed-once')
  assert.equal(await pending.result, 'cancelled')
  const fresh = h.open()
  h.rt.answerApproval(fresh.id, 'allow')
  assert.equal(await fresh.result, 'allowed-once')
  await h.ctx.dispose()
})

test('the DSH identity service is explicit and replacement cannot answer an old card', async () => {
  const h = harness(), pending = h.open()
  h.services.hostIdentity = { getSession: () => ({ accountId: 'account-a', epoch: 1 }) }
  assert.throws(() => h.rt.answerApproval(pending.id, 'allow'), error => error.code === 'bot/stale')
  assert.equal(await pending.result, 'cancelled')
  delete h.services.hostIdentity
  assert.throws(() => h.open(), error => error.code === 'bot/authentication-required')
  await h.ctx.dispose()
})

test('DSH plugin disposal withdraws pending own-chat approvals, while standalone does not need identity', async () => {
  const h = harness({ integrated: false })
  delete h.services.hostIdentity
  const pending = h.open()
  await h.ctx.dispose()
  assert.equal(await pending.result, 'cancelled')
  assert.deepEqual(h.rt.approvalsView(), [])
  pending.native.resolve('allowed-once')
  assert.equal(await pending.result, 'cancelled')
})


test('Native ApprovalService records a cancelled audit decision when a late native card allows a revoked account', async () => {
  const ctx = new Context(), events = []
  let current = { accountId: 'account-a', epoch: 1 }
  try {
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(ApprovalService, { policy: 'ask' })
    ctx.provide('hostIdentity', { getSession: () => current })
    const id = 'native-approval-account-fixture'
    const session = typeof ctx.sessions.create === 'function' ? ctx.sessions.create(id) : await (async () => {
      const { MemorySessionDataService, createLiveSession } = await import('@deepseek-ai/dsh-agent-loop-testkit')
      await ctx.plugin(MemorySessionDataService)
      return createLiveSession(ctx, { id })
    })()
    const agent = { session }
    ctx.on('session/event', (_session, event) => { events.push(event) })
    const rt = { ctx, config: { integrated: true, identityService: 'hostIdentity' }, groupOwners: new Map(), chatOwners: new Map([[session.id, 'bot']]), warn() {} }
    install(rt)
    let allow
    const entered = Promise.withResolvers()
    ctx.on('approval/request', req => new Promise(resolve => {
      allow = () => resolve('allowed-once')
      req.signal.addEventListener('abort', () => resolve('cancelled'), { once: true })
      entered.resolve()
    }))
    session.append('turn/start', { turn: 1 })
    const pending = ctx.approval.request({ agent, toolName: 'fixture-write', signal: new AbortController().signal })
    await entered.promise
    current = { accountId: 'account-b', epoch: 2 }
    allow()
    assert.equal(await pending, 'cancelled')
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const asked = events.filter(event => event.type === 'approval/asked')
    const decided = events.filter(event => event.type === 'approval/decided')
    assert.equal(asked.length, 1)
    assert.equal(decided.length, 1)
    assert.equal(decided[0].data.id, asked[0].data.id)
    assert.equal(decided[0].data.outcome, 'cancelled')
    assert.deepEqual(rt.approvalsView(), [])
  } finally { await ctx.fiber.dispose() }
})
