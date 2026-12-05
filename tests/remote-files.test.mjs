import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createRuntime } from '../test/runtime-profile.mjs'
import { fakeContext } from '../test/fake-ctx.js'
import { connectRemote, remoteKeyPair } from '../src/core/remote.js'
import { createFileTransferClient } from '../lib/core/dist/client/index.js'

async function harness(t, options = {}) {
  const home = await mkdtemp(join(tmpdir(), 'chatchat-remote-files-')), saved = new Map(), staged = new Map(), prompts = [], calls = []
  let identity = { accountId: 'owner', epoch: 1 }
  await writeFile(join(home, 'state.json'), JSON.stringify({ version: 1, mainBotIds: ['m1'], revision: 3, bots: { m1: { id: 'm1', sessionId: 'm1c', name: 'Chief', instructions: '', createdAt: 1 } }, rooms: {}, exchanges: [], exchangeTurns: {}, questions: {} }))
  const services = {
    identity: { getSession: () => identity },
    agents: { list: () => [] }, sessions: { list: () => [], flush: async () => true },
    fileUploads: { async uploadStream({ sessionId, name, data, signal }) {
      calls.push({ sessionId, name })
      const chunks = []
      for await (const chunk of data) { signal.throwIfAborted(); chunks.push(chunk) }
      await options.beforeCommit?.(signal)
      signal.throwIfAborted()
      const bytes = Buffer.concat(chunks), file = { attachmentId: 'sha256:' + createHash('sha256').update(bytes).digest('hex'), name: 'native-name.txt', bytes: bytes.length }
      const receiptId = 'native-' + staged.size
      saved.set(file.attachmentId, bytes); staged.set(receiptId, sessionId)
      return { receiptId, file }
    } },
    attachments: { async *readFileStream(ref, signal) {
      const bytes = saved.get(ref.attachmentId)
      if (!bytes) throw new Error('Native file is missing')
      for (let offset = 0; offset < bytes.length; offset += 65536) { signal.throwIfAborted(); yield bytes.subarray(offset, offset + 65536) }
    } },
  }
  const ctx = fakeContext({ services })
  ctx.sessionController = { resolveAgent: async id => ({ agent: { id, session: { id } } }), async prompt(request) {
    for (const part of request.content) if (part.type === 'file' && staged.get(part.receiptId) !== request.sessionId) throw new Error('File was not uploaded for this session')
    prompts.push(request)
  } }
  const rt = createRuntime(ctx, { home, updateCheck: false, browser: false, integrated: true, identityService: 'identity' }), grants = new Map([['phone', true], ['tablet', true]])
  const server = await rt.startBotRemote({ keyPair: remoteKeyPair(), authorize: async value => {
    if (!grants.get(value.deviceId)) throw new Error('Device revoked')
    return { deviceId: value.deviceId, expiresAt: Date.now() + 60000, check() { if (!grants.get(value.deviceId)) throw new Error('Device revoked') } }
  } })
  const clients = []
  t.after(async () => { for (const remote of clients) remote.disconnect(); await ctx.dispose(); await rm(home, { recursive: true, force: true, maxRetries: 10 }) })
  const connect = async (deviceId = 'phone') => {
    const remote = await connectRemote({ endpoint: `ws://127.0.0.1:${server.address.port}/chatchat`, publicKeyB64: server.publicKeyB64, deviceId, token: 'isolated' })
    clients.push(remote)
    const files = createFileTransferClient({ request: async (method, body) => {
      const result = await remote.request(method, body)
      if (!result.ok) throw new Error(result.error.message)
      return result.value
    } })
    return { remote, files }
  }
  return { rt, ctx, connect, grants, server, saved, prompts, calls, services, logout() { identity = { accountId: 'other', epoch: 2 } } }
}

test('remote file transport reuses Native Session upload receipts, metadata and prompt admission', async t => {
  const h = await harness(t), a = await h.connect(), bytes = Buffer.from('🦭中文'.repeat(80000))
  const uploaded = await a.files.upload({ sessionId: 'm1', bytes: bytes.length, name: 'client-name.txt', source: bytes })
  assert.equal(uploaded.sessionId, 'm1c')
  assert.deepEqual(h.calls, [{ sessionId: 'm1c', name: 'client-name.txt' }])
  assert.equal(uploaded.file.name, 'native-name.txt')
  assert.deepEqual(Buffer.concat(await Array.fromAsync(a.files.download({ attachment: uploaded.file }))), bytes)
  const content = [{ type: 'text', text: 'Read this file' }, { type: 'file', receiptId: uploaded.receiptId }]
  assert.equal((await a.remote.request('send', { sessionId: 'm1', content })).ok, true)
  assert.equal(h.prompts[0].sessionId, 'm1c')
  assert.deepEqual(h.prompts[0].content, content)
  assert.equal((await a.remote.request('send', { sessionId: 'other-session', content })).ok, false)
  assert.equal((await a.remote.request('send', { sessionId: 'm1', content: [{ type: 'file', attachment: uploaded.file }] })).error.code, 'bot/invalid')
  assert.equal((await a.remote.request('send', { sessionId: 'm1', text: 'Original plain text' })).ok, true)
  assert.equal(h.prompts.at(-1).content[0].text, 'Original plain text')
})

test('device revocation before Native storage settles yields no file or receipt and retains other devices', async t => {
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  t.after(() => release.resolve())
  const h = await harness(t, { async beforeCommit() { entered.resolve(); await release.promise } }), a = await h.connect(), b = await h.connect('tablet')
  const pending = assert.rejects(a.files.upload({ sessionId: 'm1', bytes: 3, source: Buffer.from('abc') }))
  await entered.promise
  h.grants.set('phone', false); h.server.disconnectDevice('phone'); release.resolve()
  await pending; await delay(0)
  assert.equal(h.saved.size, 0)
  assert.deepEqual(h.rt.fileTransfers.resources(), [])
  assert((await b.files.info()).capabilities.includes('upload-file'))
})

test('account or attachment provider replacement invalidates captured upload authority', async t => {
  for (const change of ['account', 'provider']) {
    const h = await harness(t), a = await h.connect()
    const result = await a.remote.request('file-upload-open', { protocol: 1, kind: 'file', sessionId: 'm1', bytes: 3 })
    assert.equal(result.ok, true)
    if (change === 'account') h.logout()
    else h.services.attachments = { ...h.services.attachments }
    const request = a.remote.request('file-upload-chunk', { protocol: 1, id: result.value.id, index: 0, data: 'YWJj' })
    if (change === 'account') await assert.rejects(request)
    else assert.equal((await request).ok, false)
    assert.equal(h.saved.size, 0)
  }
})

test('handover waits for an admitted Native upload, refuses new uploads and accepts its remaining chunks', async t => {
  const h = await harness(t), a = await h.connect()
  const result = await a.remote.request('file-upload-open', { protocol: 1, kind: 'file', sessionId: 'm1', bytes: 3 })
  assert.equal(result.ok, true)
  const drain = h.rt.handover.begin()
  assert(drain.resources.some(value => value.kind === 'file-upload' && value.sessionId === 'm1c'))
  let closed = false
  const finished = h.rt.handover.finish(drain.id, async () => { closed = true })
  await delay(25); assert.equal(closed, false)
  const refused = await a.remote.request('file-upload-open', { protocol: 1, kind: 'file', sessionId: 'm1', bytes: 1 })
  assert.equal(refused.error.code, 'bot/draining')
  assert.equal((await a.remote.request('file-upload-chunk', { protocol: 1, id: result.value.id, index: 0, data: 'YWJj' })).ok, true)
  assert.equal((await a.remote.request('file-upload-finish', { protocol: 1, id: result.value.id })).ok, true)
  assert.equal((await finished).phase, 'closed')
  assert.equal(h.saved.size, 1)
})
