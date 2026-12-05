import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { cleanupNativeFixture } from '../scripts/test-team-service.mjs'

function fixture(t, terminal = true) {
  const root = resolve(tmpdir()), home = mkdtempSync(join(root, 'chatchat-native-team-cleanup-'))
  const team = join(home, 'runtime'), core = join(home, 'data', 'dsh-chatchat', 'runtime', 'terminal')
  mkdirSync(team, { recursive: true })
  mkdirSync(core, { recursive: true })
  if (terminal) writeFileSync(join(home, 'terminal-probe-requested'), 'standalone-core-terminal-v1\n')
  t.after(() => {
    assert.equal(dirname(home), root)
    assert(basename(home).startsWith('chatchat-native-team-'))
    rmSync(home, { recursive: true, force: true })
  })
  const pid = process.pid + 100000, live = new Set([pid, pid + 1, pid + 2, pid + 3, pid + 4])
  const statuses = new Map([
    [core, { role: 'runtime', pid, holderPid: pid + 1, workerPid: pid + 2, terminals: [{ pid: pid + 3 }] }],
    [team, { role: 'team', pid: pid + 4 }],
  ])
  const calls = [], stopped = []
  let clock = 0
  const ports = {
    status: async ({ home }) => { calls.push(home); const found = statuses.get(home); if (found instanceof Error) throw found; return found },
    stop: async ({ home }) => { stopped.push(home); if (home === core) for (const value of [pid, pid + 1, pid + 2, pid + 3]) live.delete(value); else live.delete(pid + 4) },
    alive: value => live.has(value), now: () => clock, pause: async ms => { clock += ms },
  }
  return { home, core, team, pid, live, statuses, ports, calls, stopped, advance: ms => { clock += ms } }
}

test('a mobile terminal watchdog marker cleans the authenticated Core tree and original team scope', async t => {
  const f = fixture(t)
  await cleanupNativeFixture(f.home, f.ports)
  assert.deepEqual(f.calls, [f.core, f.team])
  assert.deepEqual(f.stopped, [f.core, f.team])
  assert.equal(f.live.size, 0)
})

test('old Native lanes never inspect a terminal scope without their explicit marker', async t => {
  const f = fixture(t, false)
  await cleanupNativeFixture(f.home, f.ports)
  assert.deepEqual(f.calls, [f.team])
  assert.deepEqual(f.stopped, [f.team])
})

test('missing or starting terminal status fails clearly while the original team is still cleaned', async t => {
  for (const code of ['ENOENT', 'ECONNREFUSED']) {
    const f = fixture(t)
    const original = Object.assign(new Error('The terminal did not publish status'), { code })
    f.statuses.set(f.core, original)
    await assert.rejects(cleanupNativeFixture(f.home, f.ports), error => error instanceof AggregateError && error.errors.includes(original))
    assert.deepEqual(f.stopped, [f.team])
  }
})

test('an unknown marker cannot suppress cleanup of the original team', async t => {
  const f = fixture(t)
  writeFileSync(join(f.home, 'terminal-probe-requested'), 'unknown')
  await assert.rejects(cleanupNativeFixture(f.home, f.ports), /marker|cleanup failed/)
  assert.deepEqual(f.calls, [f.team])
  assert.deepEqual(f.stopped, [f.team])
})

test('foreign roles, invalid PIDs and escaped physical scopes refuse stop but retain team cleanup', async t => {
  for (const invalid of [{ role: 'team', pid: 123 }, { role: 'runtime', pid: process.pid }, { role: 'runtime', pid: -1 }]) {
    const f = fixture(t)
    f.statuses.set(f.core, invalid)
    await assert.rejects(cleanupNativeFixture(f.home, f.ports), /cleanup failed/)
    assert.deepEqual(f.stopped, [f.team])
  }
  const f = fixture(t), other = fixture(t, false)
  rmSync(f.core, { recursive: true })
  symlinkSync(other.team, f.core, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(cleanupNativeFixture(f.home, f.ports), /cleanup failed/)
  assert.deepEqual(f.stopped, [f.team])
  assert.deepEqual(f.calls, [f.team], 'An escaped scope cannot even read foreign runtime credentials')
})

test('surviving terminal children fail within the shared original cleanup budget, without skipping team cleanup', async t => {
  const f = fixture(t)
  const stop = f.ports.stop
  f.ports.stop = async value => {
    if (value.home === f.core) { f.stopped.push(f.core); f.advance(14980) }
    else await stop(value)
  }
  await assert.rejects(cleanupNativeFixture(f.home, f.ports), error => error instanceof AggregateError && error.errors.some(value => /Core terminal.*did not stop/.test(value.message)))
  assert.deepEqual(f.stopped, [f.core, f.team])
  assert.equal(f.ports.now(), 15010)
})

test('detached holder/worker recovery uses the same private scope, not a new runtime', async t => {
  const f = fixture(t)
  f.statuses.set(f.core, { role: 'detached', services: {
    holder: { role: 'holder', pid: f.pid + 1, terminals: [{ pid: f.pid + 3 }] },
    worker: { role: 'worker', pid: f.pid + 2 },
  } })
  await cleanupNativeFixture(f.home, f.ports)
  assert.deepEqual(f.stopped, [f.core, f.team])
})
