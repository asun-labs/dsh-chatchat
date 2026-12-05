import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRuntime } from '../test/runtime-profile.mjs'
import { fakeContext } from '../test/fake-ctx.js'
import { connectRemote, remoteKeyPair } from '../src/core/remote.js'
import { createSyncClient } from '../lib/core/dist/client/index.js'

async function harness(t, instructions = '') {
  const home = await mkdtemp(join(tmpdir(), 'chatchat-sync-host-'))
  await writeFile(join(home, 'state.json'), JSON.stringify({ version: 1, mainBotIds: ['m1'], revision: 3, bots: { m1: { id: 'm1', sessionId: 'm1c', name: 'Chief', role: 'Chief of Staff', instructions, createdAt: 1 } }, rooms: {}, exchanges: [], exchangeTurns: { m1c: [7] }, questions: {} }))
  const ctx = fakeContext(), grants = new Map([['phone', true], ['tablet', true]])
  ctx.sessionController = { resolveAgent: async sessionId => ({ agent: { session: { id: sessionId, seq: 100 } } }), page: async () => ({ records: [], hasMore: false }) }
  const rt = createRuntime(ctx, { home, updateCheck: false, browser: false })
  const server = await rt.startBotRemote({ keyPair: remoteKeyPair(), authorize: async value => {
    if (!grants.get(value.deviceId)) throw Error('Device revoked')
    return { deviceId: value.deviceId, expiresAt: Date.now() + 60000, check() { if (!grants.get(value.deviceId)) throw Error('Device revoked') } }
  } })
  const clients = []
  t.after(async () => { for (const client of clients) client.disconnect(); await ctx.dispose(); await rm(home, { recursive: true, force: true, maxRetries: 10 }) })
  const connect = async (deviceId = 'phone') => {
    const remote = await connectRemote({ endpoint: `ws://127.0.0.1:${server.address.port}/chatchat`, publicKeyB64: server.publicKeyB64, deviceId, token: 'isolated-fixture' })
    clients.push(remote)
    const sync = createSyncClient({ request: async (method, body) => {
      const result = await remote.request(method, body)
      if (!result.ok) throw Object.assign(new Error(result.error.message), { code: result.error.code })
      return result.value
    } })
    return { remote, sync }
  }
  return { ctx, rt, connect, server, grants, stream(frame) { ctx.listeners.get('agent/assistant-stream')[0]({ agent: { id: 'm1c' }, frame }) } }
}

test('real original DSH projection streams over encrypted snapshot pages above the one-frame size and resumes after disconnect', async t => {
  const instructions = '🦭中文'.repeat(65000), h = await harness(t, instructions), a = await h.connect()
  await assert.rejects(a.remote.request('state', {}), error => error.code === 'remote/request-failed')
  const first = await a.sync.snapshot()
  assert.equal(first.state.bots[0].instructions, instructions)
  assert.equal(first.state.mainBotId, 'm1')
  assert.equal(first.execution.kind, 'host')
  a.remote.disconnect()
  assert.equal((await h.rt.botEndpoint('set-prefs', { accent: '#123456' })).ok, true)
  const b = await h.connect(), changes = await b.sync.events(first.cursor)
  assert(changes.events.some(item => item.event.event === 'revision'))
  assert.equal((await b.sync.snapshot()).state.prefs.accent, '#123456')
})

test('native stream snapshots preserve split Unicode and reconnect cursors never duplicate the captured prefix', async t => {
  const h = await harness(t), a = await h.connect()
  await a.sync.info()
  h.stream({ type: 'start', attemptId: 'visible', turn: 8 })
  h.stream({ type: 'chunk', attemptId: 'visible', chunk: { type: 'text-delta', text: 'Hi \ud83e' } })
  h.stream({ type: 'chunk', attemptId: 'visible', chunk: { type: 'text-delta', text: '\uddad中文' } })
  h.stream({ type: 'start', attemptId: 'hidden', turn: 7 })
  h.stream({ type: 'chunk', attemptId: 'hidden', chunk: { type: 'text-delta', text: 'private exchange' } })
  const first = await a.sync.snapshot()
  assert.equal(first.state.streaming.streams.length, 1)
  assert.equal(first.state.streaming.streams[0].text, 'Hi 🦭中文')
  assert.equal(first.state.streaming.streams[0].partial, false)
  h.stream({ type: 'chunk', attemptId: 'visible', chunk: { type: 'text-delta', text: ' after snapshot' } })
  const changes = await a.sync.events(first.cursor)
  assert.deepEqual(changes.events.map(item => item.event.data.text), [' after snapshot'])
  for (let index = 0; index < 513; index++) h.stream({ type: 'chunk', attemptId: 'visible', chunk: { type: 'text-delta', text: 'x' } })
  const recovered = await a.sync.events(changes.cursor)
  assert.equal(recovered.reset, true)
  assert.equal(recovered.state.streaming.streams[0].text, 'Hi 🦭中文 after snapshot' + 'x'.repeat(513))
  h.stream({ type: 'end', attemptId: 'visible' })
  assert.deepEqual((await a.sync.snapshot()).state.streaming.streams, [])
})

test('another device cannot read snapshot tickets and revoked readers cannot resynchronize', async t => {
  const h = await harness(t), a = await h.connect(), b = await h.connect('tablet')
  const opened = (await a.remote.request('sync-open', { protocol: 1 })).value
  const foreign = await b.remote.request('sync-page', { protocol: 1, id: opened.id, run: opened.cursor.run, index: 0 })
  assert.equal(foreign.value.reset, true)
  h.grants.set('phone', false); h.server.disconnectDevice('phone')
  await assert.rejects(a.sync.snapshot())
  assert.equal((await b.sync.snapshot()).state.mainBotId, 'm1')
})

test('bounded in-flight prefixes stay marked partial and preserve a surrogate split at the trim boundary', async t => {
  const h = await harness(t), a = await h.connect()
  await a.sync.info()
  h.stream({ type: 'start', attemptId: 'large', turn: 8 })
  h.stream({ type: 'chunk', attemptId: 'large', chunk: { type: 'text-delta', text: 'x'.repeat(70000) + '\ud83e' } })
  h.stream({ type: 'chunk', attemptId: 'large', chunk: { type: 'text-delta', text: '\uddad中文' } })
  const entry = (await a.sync.snapshot()).state.streaming.streams[0]
  assert.equal(entry.partial, true)
  assert.equal(entry.text.endsWith('🦭中文'), true)
  assert.equal(entry.text.includes('\ufffd'), false)
  assert(Buffer.byteLength(entry.text) <= 65536)
})
