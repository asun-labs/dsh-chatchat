import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname, basename, resolve } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { runtimeScope } from '../src/host/runtime-scope.js'
import { install } from '../src/host/terminal.js'
import { listenService } from '../lib/core/dist/runtime/transport.js'

test('shared DSH runtime scopes retain worker paths and reject missing or replaced integrated identities', () => {
  let session = { accountId: 'fixture-account', epoch: 1 }
  let identity = { getSession: () => session }
  const rt = { home: 'fixture-home', config: { integrated: true }, ctx: { get: () => identity } }
  const scope = runtimeScope(rt, 'cli-worker')
  assert.equal(scope.home, join(rt.home, 'runtime', 'cli-worker', createHash('sha256').update(JSON.stringify([session.accountId, session.epoch])).digest('hex')))
  scope.check()
  identity = { getSession: () => session }
  assert.throws(scope.check, error => error.code === 'bot/identity-changed')
  session = undefined
  assert.throws(() => runtimeScope(rt, 'terminal'), error => error.code === 'bot/authentication-required')
  assert.deepEqual(runtimeScope({ ...rt, config: {} }, 'cli-worker'), { home: join(rt.home, 'runtime', 'cli-worker') })
})

test('runtime scope captures identity values even when the host mutates its session object', () => {
  const session = { accountId: 'fixture-account', epoch: 1 }
  const rt = { home: 'fixture-home', config: { integrated: true }, ctx: { get: () => ({ getSession: () => session }) } }
  const service = rt.ctx.get()
  rt.ctx.get = () => service
  const first = runtimeScope(rt, 'cli-worker')
  session.epoch++
  assert.throws(first.check, error => error.code === 'bot/identity-changed')
  const second = runtimeScope(rt, 'terminal')
  session.accountId = 'another-account'
  assert.throws(second.check, error => error.code === 'bot/identity-changed')
})

test('DSH terminal authorization rejects foreign/deleted sessions, readonly input and changed account output', async () => {
  const home = mkdtempSync(join(tmpdir(), 'chatchat-dsh-terminal-'))
  let server, closed = false, readonly, identity = { accountId: 'fixture-account', epoch: 1 }, changeOnStatus = false
  const bots = new Map([['bot-a', { id: 'bot-a', hidden: true }]])
  const disposers = [], calls = [], terminals = new Map()
  const service = { getSession: () => identity }
  const rt = {
    home, config: { integrated: true }, load: async () => {},
    botOf: id => bots.get(id), selfOf: id => id === 'native-a' && bots.has('bot-a') ? 'bot-a' : undefined,
    roomOf: () => undefined, pastOwners: new Map(), readOnly: () => readonly,
    sessionFolder: session => session.header?.cwd,
    ctx: { get: () => service, sessions: { get: id => id === 'native-a' ? { id, header: { cwd: home } } : undefined }, effect: factory => { disposers.push(factory()) } },
  }
  try {
    const scope = runtimeScope(rt, 'terminal')
    server = await listenService({ home: scope.home, role: 'runtime', setup: () => ({
      hello: { capabilities: ['terminal', 'terminal-appearance'] },
      request(_client, request) {
        calls.push(request)
        if (request.type === 'status') {
          if (changeOnStatus) identity = { ...identity, epoch: identity.epoch + 1 }
          return { terminals: [...terminals.values()] }
        }
        if (request.type === 'terminal.create') terminals.set(request.terminalId, { id: request.terminalId, state: 'running', sequence: 0, cols: 80, rows: 24, snapshotAnsi: '' })
        if (request.type === 'terminal.watch') return terminals.get(request.terminalId)
        return {}
      },
    }) })
    install(rt)
    await assert.rejects(rt.terminalEndpoint('list', { sessionId: 'foreign' }), error => error.code === 'bot/not-found')
    assert.equal(calls.length, 0)
    await rt.terminalEndpoint('list', { sessionId: 'native-a' })
    readonly = 'Another host owns the team'
    await assert.rejects(rt.terminalEndpoint('create', { sessionId: 'native-a', terminalId: randomUUID() }), error => error.code === 'bot/read-only')
    assert.equal(calls.filter(x => x.type === 'terminal.create').length, 0)
    readonly = undefined
    const created = await rt.terminalEndpoint('create', { sessionId: 'native-a', terminalId: randomUUID() })
    assert.equal(calls.find(x => x.type === 'terminal.create').cwd, home)
    bots.delete('bot-a')
    await assert.rejects(rt.terminalEndpoint('input', { sessionId: 'native-a', viewerId: created.viewerId, text: 'no' }), error => error.code === 'bot/not-found')
    assert.equal(calls.filter(x => x.type === 'terminal.input').length, 0)
    bots.set('bot-a', { id: 'bot-a' })
    changeOnStatus = true
    await assert.rejects(rt.terminalEndpoint('list', { sessionId: 'native-a' }), error => error.code === 'bot/identity-changed')
    for (const dispose of disposers) dispose()
    closed = true
    await assert.rejects(rt.terminalEndpoint('list', { sessionId: 'native-a' }), /closed/)
  } finally {
    if (!closed) for (const dispose of disposers) dispose()
    await server?.close()
    assert.equal(dirname(home), resolve(tmpdir()))
    assert(basename(home).startsWith('chatchat-dsh-terminal-'))
    await rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  }
})
