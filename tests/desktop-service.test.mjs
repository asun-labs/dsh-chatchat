import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { connectTeamRuntime } from '../src/core/runtime/team.js'
import { setTimeout as delay } from 'node:timers/promises'
import { desktopHostAdapter, desktopServiceDescriptor, createDesktopServiceClient, stopDesktopTeamService } from '../src/service/desktop.js'
import { serveTeamRuntime } from '../src/core/runtime/team.js'

function fixture(t, { deferredReady = false } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'chatchat-desktop-service-'))
  t.after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5 }))
  const desktopModule = join(home, 'desktop.mjs')
  writeFileSync(desktopModule, 'export const fixture = true')
  const options = { runtimeHome: join(home, 'runtime'), profileDirectory: join(home, 'native/profiles/desktop'), installationAnchor: join(home, 'sdk/package.json'),
    dshHome: join(home, 'native'), teamHome: join(home, 'team'), desktopModule, runtimeDirectory: join(home, 'desktop'), executable: process.execPath }
  const calls = [], drags = []
  const host = { start: async () => ({}), controlTeam: async (action, id) => { calls.push([action, id]); return { phase: action === 'finish' ? 'closed' : 'accepting', id: action === 'drain' ? 'fixture-drain' : id ?? null } },
    stop: async value => { calls.push(['stop', value]) }, collectInjections: async () => ['native-injections'], startupEntries: async () => ['native-loader'],
    setLogging: async value => { calls.push(['logging', value]) }, setBrowserAccess: async value => { calls.push(['browser', value]) }, updateTasks: async value => { calls.push(['update', value]); return true },
    dragResources: { resolve: (address, signal) => new Promise((resolve, reject) => { drags.push({ address, signal, resolve }); signal.addEventListener('abort', () => reject(signal.reason), { once: true }) }) },
  }
  const adapter = desktopHostAdapter(host, options)
  const ready = { url: 'http://127.0.0.1:12345/?token=fixture', injections: [], nativeToken: 'a'.repeat(43), hostPid: 12345, fileDrag: true, teamHandover: true }
  if (!deferredReady) adapter.ready(ready)
  return { home, options, calls, drags, adapter, ready }
}

test('desktop identity fences code, runtime and profile but does not persist renderer credentials', t => {
  const { options } = fixture(t), pin = desktopServiceDescriptor(options)
  assert.equal(desktopServiceDescriptor({ ...options, environment: { PRIVATE_FIXTURE: 'not-in-identity' } }).identity, pin.identity)
  assert.equal(JSON.stringify(pin).includes('PRIVATE_FIXTURE'), false)
  assert.notEqual(desktopServiceDescriptor({ ...options, runtimeDirectory: options.runtimeDirectory + '-other' }).identity, pin.identity)
  assert.throws(() => desktopServiceDescriptor({ ...options, desktopModule: 'relative' }), /absolute/)
  writeFileSync(options.desktopModule, 'export const fixture = false')
  assert.notEqual(desktopServiceDescriptor(options).identity, pin.identity)
})

test('desktop attachment is exclusive; detach cancels its capabilities and refuses stale permission replies', async t => {
  const { adapter, calls } = fixture(t), channel = adapter.host.channel, first = {}, next = {}, replies = [], events = []
  await assert.rejects(channel.request(first, { command: 'injections' }), /unavailable/)
  const attached = await channel.request(first, { command: 'attach' }, value => { events.push(value); return Promise.resolve() })
  await assert.rejects(channel.request(next, { command: 'attach' }, async () => {}), /unavailable/)
  const permission = adapter.permission('query', 'microphone')
  const rejected = assert.rejects(permission, /unavailable/)
  const id = events.at(-1).id
  channel.disconnect(first)
  await rejected
  assert.deepEqual(calls, [])
  await channel.request(next, { command: 'attach' }, async value => { replies.push(value) })
  await assert.rejects(channel.request(first, { command: 'permission-result', lease: attached.lease, permissionId: id, snapshot: {} }), /unavailable/)
  const pending = adapter.permission('query', 'microphone')
  const lease = (await (async () => { channel.disconnect(next); await assert.rejects(pending, /unavailable/); return channel.request(next, { command: 'attach' }, async () => {}) })()).lease
  await assert.rejects(channel.request(next, { command: 'permission-result', lease, permissionId: id, snapshot: {} }), /Stale/)
  await assert.rejects(channel.request(next, { command: 'browser-access', enabled: 'yes' }), /Invalid/)
  await assert.rejects(channel.request(next, { command: 'update-tasks', action: 'arbitrary' }), /Invalid/)
  await assert.rejects(channel.request(next, { command: 'logging', value: {} }), /Invalid/)
  channel.disconnect(next)
})

test('a real authenticated team channel preserves native permission replies during file reads, reconnects and stops gracefully', async t => {
  const { options, adapter, drags, calls } = fixture(t), failures = [], seen = []
  const descriptor = desktopServiceDescriptor(options)
  const service = await serveTeamRuntime({ home: options.runtimeHome, identity: descriptor.identity, openHost: async () => adapter.host })
  let client, next
  try {
    adapter.platformSession({ fixture: 'private-grant' })
    client = createDesktopServiceClient({ ...options, backupDirectory: join(options.runtimeHome, 'must-not-create-on-reconnect') }, { onFailure: error => failures.push(error), onPlatformSession: value => seen.push(value),
      onPermission: async (action, permission) => ({ permission, status: 'denied', canRequest: false, canOpenSettings: true }) })
    assert.equal((await client.start()).nativeToken, 'a'.repeat(43))
    assert.deepEqual(seen, [{ fixture: 'private-grant' }])
    assert.deepEqual(await client.collectInjections(), ['native-injections'])
    assert.deepEqual(await client.startupEntries(), ['native-loader'])
    const signal = new AbortController(), drag = client.dragResources.resolve('fixture-native-file', signal.signal)
    const dragged = assert.rejects(drag, /unavailable|abort/i)
    const deadline = Date.now() + 3000
    while (!drags.length && Date.now() < deadline) await delay(10)
    assert.equal(drags.length, 1)
    assert.equal((await adapter.permission('query', 'microphone')).status, 'denied')
    signal.abort(); await dragged
    assert.equal(drags[0].signal.aborted, true)
    await client.setBrowserAccess(false)
    await client.setLogging({ developerLogging: false, logLevel: 'info' })
    assert.equal(await client.updateTasks('inspect'), true)
    await client.detach()
    assert.deepEqual(seen.at(-1), null)
    assert.equal(calls.some(([name]) => name === 'stop'), false)
    next = createDesktopServiceClient(options, { onFailure: error => failures.push(error) })
    const deadline2 = Date.now() + 3000
    while ((await adapter.host.status()).desktopAttached && Date.now() < deadline2) await delay(10)
    assert.equal((await next.start()).hostPid, 12345)
    await next.stop()
    assert(calls.some(([name, graceful]) => name === 'stop' && graceful === true))
    assert.deepEqual(failures, [])
  } finally { await client?.detach(); await next?.detach(); await service.close() }
})


test('desktop startup stays queryable while its Native Host is not ready yet', async t => {
  const { options, adapter, ready } = fixture(t, { deferredReady: true })
  const service = await serveTeamRuntime({ home: options.runtimeHome, identity: desktopServiceDescriptor(options).identity, openHost: async () => adapter.host })
  const client = createDesktopServiceClient(options)
  let completed = false
  const starting = client.start().then(value => { completed = true; return value })
  void starting.catch(() => {})
  try {
    let entries
    const deadline = Date.now() + 3000
    while (!entries && Date.now() < deadline) {
      try { entries = await client.startupEntries() } catch { await delay(10) }
    }
    assert.deepEqual(entries, ['native-loader'])
    assert.equal(completed, false)
    assert.equal(client.pid, undefined)
    assert.equal(client.dragResources, undefined)
    adapter.ready(ready)
    assert.equal((await starting).hostPid, ready.hostPid)
  } finally { adapter.ready(ready); await starting.catch(() => {}); await client.detach(); await service.close() }
})


test('explicit service stop waits for its own supervisor exit and tolerates a service already stopped', async t => {
  const { home, options } = fixture(t)
  const marker = join(home, 'closed.txt'), entry = join(home, 'service-fixture.mjs')
  const module = new URL('../src/core/runtime/team.js', import.meta.url).href
  writeFileSync(entry, `import { serveTeamRuntime } from ${JSON.stringify(module)}
import { writeFileSync } from 'node:fs'
await serveTeamRuntime({ home: process.argv[2], identity: process.argv[3], openHost: async () => ({ status: async () => ({}), connection: async () => ({}), close: async () => { writeFileSync(process.argv[4], 'closed') } }) })`)
  const child = spawn(process.execPath, [entry, options.runtimeHome, desktopServiceDescriptor(options).identity, marker], { stdio: 'pipe' })
  const exited = once(child, 'exit')
  t.after(async () => { if (child.exitCode === null) child.kill(); await exited })
  let connection
  const deadline = Date.now() + 5000
  while (!connection && Date.now() < deadline) {
    try { connection = await connectTeamRuntime({ home: options.runtimeHome, identity: desktopServiceDescriptor(options).identity }) }
    catch { await delay(15) }
  }
  assert(connection, 'fixture service started')
  connection.disconnect()
  await stopDesktopTeamService(options)
  assert.equal((await exited)[0], 0)
  assert.equal(readFileSync(marker, 'utf8'), 'closed')
  await stopDesktopTeamService(options)
})


test('closing a desktop during Native startup rejects its readiness wait without stopping background work', async t => {
  const { options, adapter, calls } = fixture(t, { deferredReady: true })
  const service = await serveTeamRuntime({ home: options.runtimeHome, identity: desktopServiceDescriptor(options).identity, openHost: async () => adapter.host })
  const client = createDesktopServiceClient(options)
  const starting = client.start()
  const rejected = assert.rejects(starting, /disconnect|cancel|closed/i)
  try {
    const deadline = Date.now() + 3000
    while (!(await adapter.host.status()).desktopAttached && Date.now() < deadline) await delay(10)
    // Readiness runs on an auxiliary connection so native startup queries stay available.
    await delay(20)
    await client.detach()
    await rejected
    assert.equal(calls.some(([name]) => name === 'stop'), false)
  } finally { await client.detach(); await service.close() }
})
