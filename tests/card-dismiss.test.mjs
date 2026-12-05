import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fakeContext } from '../test/fake-ctx.js'
import { install as installStore } from '../src/host/store.js'
import { install as installChannel } from '../src/host/channel.js'
import { install as installRemote } from '../src/host/remote.js'

async function harness(t) {
  const temporaryRoot = resolve(tmpdir()), home = await mkdtemp(join(temporaryRoot, 'chatchat-card-dismiss-'))
  const ctx = fakeContext(), closed = []
  const rt = { ctx, home, statePath: join(home, 'state.json'), config: {}, warn() {}, autoRoomName: () => 'Room', retitleRoom: async () => {} }
  installStore(rt)
  await rt.load()
  rt.closeCard = (session, card, outcome) => closed.push({ session, card, outcome })
  installChannel(rt)
  installRemote(rt)
  t.after(async () => { await ctx.dispose(); assert.equal(dirname(home), temporaryRoot); await rm(home, { recursive: true, force: true, maxRetries: 10 }) })
  const seed = async () => {
    rt.state.questions.native = { id: 'new-question', question: 'Latest question', future: { kept: true } }
    rt.state.views.native = { id: 'new-view', title: 'Latest view', view: { type: 'text', text: 'Keep' } }
    await rt.save()
  }
  return { rt, closed, seed, bytes: () => readFile(rt.statePath, 'utf8') }
}

test('conditional dismiss refuses replaced, missing and malformed IDs without changing Native cards', async t => {
  const h = await harness(t)
  await h.seed()
  const before = await h.bytes()
  for (const [endpoint, key] of [['dismiss-question', 'questionId'], ['dismiss-view', 'viewId']]) {
    for (const id of ['old-card', '', 0, false]) {
      const answer = await h.rt.botEndpoint(endpoint, { sessionId: 'native', [key]: id })
      assert.equal(answer.ok, false)
      assert.equal(answer.error.code, 'bot/stale')
      assert.equal(await h.bytes(), before)
    }
    assert.equal((await h.rt.botEndpoint(endpoint, { sessionId: 'unknown-part', [key]: 'new-question' })).ok, false)
  }
  assert.deepEqual(h.closed, [])
})

test('conditional dismiss closes only its named exact session and retains legacy callers', async t => {
  const h = await harness(t)
  for (const [endpoint, key, field, id] of [
    ['dismiss-question', 'questionId', 'questions', 'new-question'],
    ['dismiss-view', 'viewId', 'views', 'new-view'],
  ]) {
    await h.seed()
    const card = h.rt.state[field].native
    assert.equal((await h.rt.botEndpoint(endpoint, { sessionId: 'native', [key]: id })).ok, true)
    assert.equal(h.rt.state[field].native, undefined)
    assert.deepEqual(h.closed.at(-1), { session: 'native', card, outcome: 'dismissed' })
    assert.equal((await h.rt.botEndpoint(endpoint, { sessionId: 'native', [key]: id })).ok, false)
    await h.seed()
    assert.equal((await h.rt.botEndpoint(endpoint, { sessionId: 'native' })).ok, true)
    assert.equal(h.rt.state[field].native, undefined)
  }
})

test('Native sync advertises conditional dismiss only when the guarded channel is installed', async t => {
  const h = await harness(t)
  const answer = await h.rt.syncEndpoint('info', { protocol: 1 })
  assert(answer.capabilities.includes('conditional-card-dismiss'))
  h.rt.conditionalCardDismiss = false
  assert.equal((await h.rt.syncEndpoint('info', { protocol: 1 })).capabilities.includes('conditional-card-dismiss'), false)
})
