import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context, Service } from '@deepseek-ai/cordis'
import { randomUUID } from 'node:crypto'
import fs, { mkdtemp, readFile, rm } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fakeContext } from '../test/fake-ctx.js'
import { install as installStore } from '../src/host/store.js'
import { install as installChannel } from '../src/host/channel.js'
import { install as installApprovals } from '../src/host/approvals.js'
import { install as installRemote } from '../src/host/remote.js'
import { install as installTerminal } from '../src/host/terminal.js'
import { runtimeScope } from '../src/host/runtime-scope.js'
import { listenService } from '../lib/core/dist/runtime/transport.js'
import { connectRemote, remoteKeyPair } from '../src/core/remote.js'

async function harness(t) {
  const home = await mkdtemp(join(tmpdir(), 'chatchat-dsh-remote-')), grants = new Map([['phone', true], ['tablet', true]])
  let session = { accountId: 'account-a', epoch: 1 }, client
  const ctx = fakeContext({ services: { hostIdentity: { getSession: () => session } } })
  const rt = { ctx, home, statePath: join(home, 'state.json'), config: { integrated: true, identityService: 'hostIdentity' }, warn() {}, autoRoomName: () => 'Room', retitleRoom: async () => {} }
  installStore(rt)
  await rt.load()
  await rt.save()
  installChannel(rt)
  rt.groupOwners = new Map()
  rt.chatOwners = new Map([['native', 'bot']])
  installApprovals(rt)
  installRemote(rt)
  const options = { keyPair: remoteKeyPair(), async authorize(value) {
    if (value.token !== 'fixture-device-token' || !grants.get(value.deviceId)) throw new Error('Device refused')
    return { deviceId: value.deviceId, expiresAt: Date.now() + 60000, check() { if (!grants.get(value.deviceId)) throw new Error('Device revoked') } }
  } }
  const server = await rt.startBotRemote(options)
  const offer = { endpoint: `ws://127.0.0.1:${server.address.port}/chatchat`, publicKeyB64: server.publicKeyB64, deviceId: 'phone', token: 'fixture-device-token' }
  const clients = []
  t.after(async () => { for (const item of clients) item.disconnect(); await ctx.dispose(); await rm(home, { recursive: true, force: true, maxRetries: 5 }) })
  return { rt, ctx, home, grants, options, server, setSession(value) { session = value }, async connect(deviceId = 'phone') { client = await connectRemote({ ...offer, deviceId }); clients.push(client); return client } }
}

test('encrypted DSH requests use the original Bot handler and persist through its existing store', async t => {
  const h = await harness(t), client = await h.connect()
  assert.equal((await client.request('set-prefs', { theme: 'dark' })).ok, true)
  const saved = JSON.parse(await readFile(join(h.home, 'state.json'), 'utf8'))
  assert.equal(saved.prefs.theme, 'dark')
  await assert.rejects(h.rt.startBotRemote(h.options), /already running/)
  h.setSession({ accountId: 'account-b', epoch: 2 })
  await assert.rejects(client.request('set-prefs', { theme: 'light' }), /closed|disconnected/)
  assert.equal(JSON.parse(await readFile(join(h.home, 'state.json'), 'utf8')).prefs.theme, 'dark')
  await assert.rejects(h.connect(), error => error.code === 'remote/authentication-failed')
})

test('two authorized remote devices race the same original DSH approval exactly once', async t => {
  const h = await harness(t), a = await h.connect(), b = await h.connect('tablet')
  const native = Promise.withResolvers(), request = { agent: { session: { id: 'native' } }, toolName: 'fixture-write' }
  const pending = h.ctx.listeners.get('approval/request')[0](request, () => native.promise)
  const id = h.rt.approvalsView()[0].id
  const answers = await Promise.all([a.request('approval-answer', { id, choice: 'allow' }), b.request('approval-answer', { id, choice: 'allow' })])
  assert.equal(answers.filter(value => value.ok === true).length, 1)
  assert.equal(answers.find(value => value.ok === false).error.code, 'bot/stale')
  assert.equal(await pending, 'allowed-once')
  native.resolve('rejected')
  assert.deepEqual(h.rt.approvalsView(), [])
})

test('device disconnect and plugin disposal keep the other original client usable and close owned listeners', async t => {
  const h = await harness(t), a = await h.connect(), b = await h.connect('tablet')
  h.grants.set('phone', false)
  h.server.disconnectDevice('phone')
  await assert.rejects(a.request('set-prefs', { theme: 'dark' }), /closed|disconnected/)
  assert.equal((await b.request('set-prefs', { theme: 'light' })).ok, true)
  await h.ctx.dispose()
  await assert.rejects(b.request('set-prefs', { theme: 'dark' }), /closed|disconnected/)
  await assert.rejects(h.rt.startBotRemote(h.options), /disposed/)
})


test('revoking a remote device during the original atomic file write prevents its commit', async t => {
  const h = await harness(t), client = await h.connect()
  const original = await readFile(join(h.home, 'state.json'), 'utf8')
  const entered = Promise.withResolvers(), release = Promise.withResolvers(), write = fs.writeFile
  fs.writeFile = async (path, ...args) => {
    await write(path, ...args)
    if (path === join(h.home, `state.json.${process.pid}.tmp`)) { entered.resolve(); await release.promise }
  }
  syncBuiltinESMExports()
  try {
    const pending = assert.rejects(client.request('set-prefs', { theme: 'dark' }), /closed|disconnected/)
    await entered.promise
    const tablet = await h.connect('tablet')
    const accepted = tablet.request('set-prefs', { accent: '#112233' })
    h.grants.set('phone', false)
    release.resolve()
    await pending
    assert.equal(h.rt.state.prefs.theme, undefined)
    assert.equal((await accepted).ok, true)
    const saved = JSON.parse(await readFile(join(h.home, 'state.json'), 'utf8'))
    assert.equal(saved.prefs.theme, undefined)
    assert.equal(saved.prefs.accent, '#112233')
  } finally { release.resolve(); fs.writeFile = write; syncBuiltinESMExports() }
})


test('remote text is queued through the original DSH SessionController instead of a second chat runtime', async t => {
  const h = await harness(t), client = await h.connect(), prompts = []
  h.rt.ensureCapabilities = async sessionId => assert.equal(sessionId, 'native')
  h.ctx.sessionController = { async prompt(value, signal) { prompts.push({ value, signal }) } }
  assert.equal((await client.request('send', { sessionId: 'native', text: 'Remote native input' })).ok, true)
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].value.sessionId, 'native')
  assert.equal(prompts[0].value.mode, 'queue')
  assert.deepEqual(prompts[0].value.content, [{ type: 'text', text: 'Remote native input' }])
  assert.match(prompts[0].value.requestId, /^[0-9a-f-]{36}$/)
  assert(prompts[0].signal instanceof AbortSignal)
})


test('remote terminal control cannot cross connections and disconnect releases its lease while the terminal survives', async t => {
  const h = await harness(t), terminals = new Map(), owners = new Map(), disconnected = new Map(), calls = []
  h.rt.selfOf = id => id === 'native' ? 'bot' : undefined
  h.rt.botOf = id => id === 'bot' ? { id } : undefined
  h.rt.roomOf = () => undefined
  h.rt.pastOwners = new Map()
  h.rt.sessionFolder = () => h.home
  h.ctx.sessions = { get: () => ({ id: 'native' }) }
  installTerminal(h.rt)
  const runtime = await listenService({ home: runtimeScope(h.rt, 'terminal').home, role: 'runtime', setup: () => ({
    hello: { capabilities: ['terminal', 'terminal-appearance'] },
    disconnect(client) {
      for (const [id, owner] of owners) if (owner === client) { owners.delete(id); disconnected.get(id)?.resolve() }
    },
    request(client, request) {
      calls.push(request)
      const id = request.terminalId
      if (request.type === 'terminal.create') {
        terminals.set(id, { id, state: 'running', sequence: 0, cols: 80, rows: 24, snapshotAnsi: '' })
        disconnected.set(id, Promise.withResolvers())
      }
      if (request.type === 'terminal.claim') { owners.set(id, client); return {} }
      if (request.type === 'terminal.watch') { client.watched.add(id); return terminals.get(id) }
      if (request.type === 'terminal.unwatch') { client.watched.delete(id); return {} }
      if (request.type === 'terminal.info') return terminals.get(id)
      if (request.type === 'terminal.input' && owners.get(id) !== client) throw Error('Input control is required')
      return {}
    },
  }) })
  try {
    const a = await h.connect(), b = await h.connect('tablet'), again = await h.connect()
    const first = (await a.request('terminal-create', { sessionId: 'native', terminalId: randomUUID() })).value
    const second = (await b.request('terminal-create', { sessionId: 'native', terminalId: randomUUID() })).value
    assert(first?.viewerId); assert(second?.viewerId)
    const target = { sessionId: 'native', viewerId: first.viewerId, afterSequence: 0, text: 'foreign input', connection: { id: 'spoof' } }
    for (const client of [b, again]) for (const method of ['terminal-poll', 'terminal-input', 'terminal-close']) {
      assert.equal((await client.request(method, target)).ok, false)
    }
    assert.equal((await h.rt.botEndpoint('terminal-poll', target)).ok, false)
    assert.equal((await a.request('terminal-input', { ...target, text: 'own input' })).ok, true)
    const released = disconnected.get(first.snapshot.id).promise
    a.disconnect()
    await Promise.race([released, new Promise((_, reject) => { const timer = setTimeout(() => reject(Error('Disconnected remote retained terminal control')), 2000); timer.unref() })])
    assert.equal((await b.request('terminal-poll', { sessionId: 'native', viewerId: second.viewerId, afterSequence: 0 })).ok, true)
    const attached = (await again.request('terminal-attach', { sessionId: 'native', terminalId: first.snapshot.id })).value
    assert.equal(attached.controlled, false)
    assert.equal((await again.request('terminal-claim', { sessionId: 'native', viewerId: attached.viewerId })).ok, true)
    assert.equal(terminals.get(first.snapshot.id).state, 'running')
    assert.equal(calls.filter(item => item.type === 'terminal.input').length, 1)
    assert.equal(calls.filter(item => item.type === 'terminal.cancel').length, 0)
  } finally { await h.ctx.dispose(); await runtime.close() }
})


async function managedHarness(t, records = new Map()) {
  let session = { accountId: 'owner-a', epoch: 1 }, writing = Promise.resolve()
  const ctx = fakeContext({ services: { hostIdentity: { getSession: () => session }, credentials: {
    async readRecord(key) { return structuredClone(records.get(key)) },
    modifyRecord(key, mutate) {
      const task = writing.then(async () => {
        const next = await mutate(structuredClone(records.get(key)))
        if (next !== undefined) { records.set(key, structuredClone(next)); ctx.emit('credentials/record-updated', key) }
        return structuredClone(records.get(key))
      })
      writing = task.catch(() => {})
      return task
    },
  } } })
  const rt = { home: 'isolated-fixture-home', ctx, config: { integrated: true, identityService: 'hostIdentity' }, botEndpoint: async () => ({ ok: true, value: 'original channel' }) }
  installRemote(rt)
  t.after(() => ctx.dispose())
  return { rt, ctx, records, setSession(value) { session = value } }
}

test('Host credential grants keep stable pairing keys across restart and revoke tokens durably', async t => {
  const h = await managedHarness(t)
  assert.deepEqual((await h.rt.remoteEndpoint('state')).devices, [])
  assert.equal(h.records.size, 0)
  await h.rt.remoteEndpoint('start', { host: '127.0.0.1', port: 0 })
  const offer = await h.rt.remoteEndpoint('create-device', { name: 'My phone' }), a = await connectRemote(offer)
  t.after(() => a.disconnect())
  assert.equal((await a.request('state', {})).value, 'original channel')
  assert(!JSON.stringify([...h.records.values()]).includes(offer.token))
  const metadata = await h.rt.remoteEndpoint('state')
  assert.equal(metadata.devices.length, 1)
  assert(!JSON.stringify(metadata).includes(offer.token))
  await h.ctx.dispose()
  const restarted = await managedHarness(t, h.records)
  const status = await restarted.rt.remoteEndpoint('start', { host: '127.0.0.1', port: 0 })
  const changed = { ...offer, endpoint: `ws://127.0.0.1:${status.address.port}/chatchat` }
  const b = await connectRemote(changed)
  t.after(() => b.disconnect())
  assert.equal((await b.request('state', {})).ok, true)
  await restarted.rt.remoteEndpoint('revoke-device', { deviceId: offer.deviceId })
  await assert.rejects(b.request('state', {}))
  await assert.rejects(connectRemote(changed))
  assert.deepEqual((await restarted.rt.remoteEndpoint('state')).devices, [])
})

test('account namespaces and credential changes cannot adopt another owner paired devices', async t => {
  const h = await managedHarness(t)
  await h.rt.remoteEndpoint('start', { host: '127.0.0.1', port: 0 })
  const offer = await h.rt.remoteEndpoint('create-device', { name: 'Owner A phone' })
  h.setSession({ accountId: 'owner-b', epoch: 2 })
  assert.deepEqual((await h.rt.remoteEndpoint('state')).devices, [])
  assert.equal(h.records.size, 1)
  const next = await h.rt.remoteEndpoint('start', { host: '127.0.0.1', port: 0 })
  await assert.rejects(connectRemote({ ...offer, endpoint: `ws://127.0.0.1:${next.address.port}/chatchat` }))
  h.setSession({ accountId: 'owner-a', epoch: 3 })
  assert.equal((await h.rt.remoteEndpoint('state')).devices[0].name, 'Owner A phone')
  const started = await h.rt.remoteEndpoint('start', { host: '127.0.0.1', port: 0 })
  const a = await connectRemote({ ...offer, endpoint: `ws://127.0.0.1:${started.address.port}/chatchat` })
  t.after(() => a.disconnect())
  const key = [...h.records.keys()].find(key => h.records.get(key).payload.devices.length)
  h.records.delete(key); h.ctx.emit('credentials/record-updated', key)
  await assert.rejects(a.request('state', {}))
})

test('remote management stays local and a duplicate start never closes the current listener', async t => {
  const h = await harness(t), client = await h.connect()
  assert.equal((await client.request('remote-state', {})).error.code, 'bot/refused')
  const managed = await managedHarness(t)
  await managed.rt.remoteEndpoint('start', { host: '127.0.0.1', port: 0 })
  const offer = await managed.rt.remoteEndpoint('create-device', { name: 'Phone' }), device = await connectRemote(offer)
  t.after(() => device.disconnect())
  await assert.rejects(managed.rt.remoteEndpoint('start', { host: '127.0.0.1', port: 0 }), /already/)
  assert.equal((await device.request('state', {})).ok, true)
  await assert.rejects(managed.rt.remoteEndpoint('start', { host: '203.0.113.1', port: 1 }), /local interface/)
})


test('real Cordis traced service reads retain identity while account epoch changes still close remote access', async () => {
  const ctx = new Context(), records = new Map()
  let session = { accountId: 'traced-owner', epoch: 1 }
  class Identity extends Service { getSession() { return session } }
  class Credentials extends Service {
    async readRecord(key) { return structuredClone(records.get(key)) }
    async modifyRecord(key, mutate) {
      const next = await mutate(structuredClone(records.get(key)))
      if (next !== undefined) { records.set(key, structuredClone(next)); this.ctx.emit('credentials/record-updated', key) }
      return structuredClone(records.get(key))
    }
  }
  new Identity(ctx, 'hostIdentity'); new Credentials(ctx, 'credentials')
  assert.notEqual(ctx.get('credentials'), ctx.get('credentials'))
  const rt = { ctx, home: 'traced-fixture-home', config: { integrated: true, identityService: 'hostIdentity' }, botEndpoint: async () => ({ ok: true }) }
  installRemote(rt)
  let client
  try {
    assert.deepEqual((await rt.remoteEndpoint('state')).devices, [])
    const scope = runtimeScope(rt, 'terminal')
    scope.check()
    await rt.remoteEndpoint('start', { host: '127.0.0.1', port: 0 })
    const offer = await rt.remoteEndpoint('create-device', { name: 'Traced phone' })
    client = await connectRemote(offer)
    assert.equal((await client.request('runtime-status', {})).ok, true)
    session = { ...session, epoch: 2 }
    assert.throws(scope.check, error => error.code === 'bot/identity-changed')
    await assert.rejects(client.request('runtime-status', {}))
    assert.equal((await rt.remoteEndpoint('state')).devices[0].id, offer.deviceId)
  } finally { client?.disconnect(); await ctx.fiber.dispose() }
})


test('draining keeps local remote stop and device revocation available while refusing new pairing', async t => {
  const h = await harness(t), calls = []
  h.rt.remoteEndpoint = async method => { calls.push(method); return {} }
  h.rt.handover = { run(operation, continuation) {
    if (!continuation) throw Object.assign(new Error('Host is draining'), { code: 'bot/draining' })
    return operation()
  } }
  for (const method of ['stop', 'revoke-device']) assert.equal((await h.rt.botEndpoint('remote-' + method, {})).ok, true)
  for (const method of ['start', 'create-device']) assert.equal((await h.rt.botEndpoint('remote-' + method, {})).error.code, 'bot/draining')
  assert.deepEqual(calls, ['stop', 'revoke-device'])
})


test('credentials admitted before a stop retain their durable grant and original endpoint without dereferencing a closed listener', async t => {
  const h = await managedHarness(t)
  const started = await h.rt.remoteEndpoint('start', { host: '127.0.0.1', port: 0 })
  const service = h.ctx.get('credentials'), original = service.modifyRecord.bind(service)
  const entered = Promise.withResolvers(), release = Promise.withResolvers()
  service.modifyRecord = async (...args) => {
    const value = await original(...args)
    if (value.payload.devices.length) { entered.resolve(); await release.promise }
    return value
  }
  const creating = h.rt.remoteEndpoint('create-device', { name: 'Phone' })
  void creating.catch(() => {})
  await entered.promise
  await h.rt.remoteEndpoint('stop')
  release.resolve()
  const offer = await creating
  assert.equal(offer.endpoint, `ws://127.0.0.1:${started.address.port}/chatchat`)
  const state = await h.rt.remoteEndpoint('state')
  assert.equal(state.running, false)
  assert.equal(state.devices[0].id, offer.deviceId)
})
