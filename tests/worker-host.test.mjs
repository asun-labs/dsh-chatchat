import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { workerReceipts, workerRequests } from '../src/host/local-agents/worker-receipts.js'

test('receipt recovery folds old session events and excludes interrupted or foreign messages', () => {
  const receipt = { kind: 'chatchat-worker', version: 1, runId: 'fixture-run', sequence: 5, native: { private: 'not needed for acknowledgement' } }
  const complete = { type: 'assistant/message', data: { message: { source: { replayState: { response: receipt } } } } }
  const empty = workerReceipts.init()
  assert.equal(workerReceipts.apply(empty, { type: 'assistant/message', data: { message: { source: { provider: 'old-embedded' } } } }), empty)
  assert.equal(workerReceipts.apply(empty, { ...complete, data: { ...complete.data, interrupted: true } }), empty)
  const recovered = workerReceipts.apply(empty, complete)
  assert.deepEqual(recovered, [{ kind: 'chatchat-worker', version: 1, runId: 'fixture-run', sequence: 5 }])
  assert.deepEqual(workerReceipts.apply(recovered, complete), recovered, 'replayed receipts do not grow the derived checkpoint')
  assert.deepEqual(workerReceipts.stateSchema.parse(recovered), recovered)
  assert.throws(() => workerReceipts.stateSchema.parse({}))
  assert.throws(() => workerReceipts.stateSchema.parse([{ kind: 'foreign' }]))
})

test('admission recovery retains disposed and interrupted work and clears completed or user-stopped work', () => {
  const request = { kind: 'chatchat-worker-request', version: 1, requestId: 'a'.repeat(64), runtime: 'b'.repeat(64), scope: 'c'.repeat(64) }
  const state = workerRequests.apply(workerRequests.init(), { type: 'plugin:dsh-chatchat/worker-request', ignorable: true, data: request })
  const ended = kind => ({ type: 'turn/end', data: { reason: { kind: 'aborted', reason: { kind } } } })
  assert.equal(workerRequests.apply(state, ended('disposed')), request)
  assert.equal(workerRequests.apply(state, ended('user')), null)
  const complete = { type: 'assistant/message', data: { message: { source: { replayState: { response: { kind: 'chatchat-worker', version: 1, requestId: request.requestId } } } } } }
  assert.equal(workerRequests.apply(state, { ...complete, data: { ...complete.data, interrupted: true } }), request)
  assert.equal(workerRequests.apply(state, complete), null)
  assert.equal(workerRequests.apply(null, { type: 'user/message', data: {} }), null, 'old native histories need no migration')
  assert.equal(workerRequests.stateSchema.parse(null), null)
  assert.throws(() => workerRequests.stateSchema.parse({ ...request, scope: 'bad' }))
})

for (const fixture of ['worker-host', 'worker-host-restart', 'worker-group-restart', 'worker-group-parallel-restart']) test(`native DSH worker lifecycle: ${fixture}`, () => {
  const home = mkdtempSync(join(tmpdir(), 'chatchat-worker-host-'))
  try {
    const env = Object.fromEntries(['SystemRoot', 'WINDIR', 'ComSpec', 'PATH', 'PATHEXT'].filter(key => process.env[key]).map(key => [key, process.env[key]]))
    Object.assign(env, { HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TEMP: home, TMP: home, DSH_HOME: join(home, 'dsh'), CLAUDE_CONFIG_DIR: join(home, 'claude'), CODEX_HOME: join(home, 'codex'), PI_CODING_AGENT_DIR: join(home, 'pi'), XDG_CONFIG_HOME: home, XDG_DATA_HOME: home, XDG_CACHE_HOME: home })
    const result = spawnSync(process.execPath, ['--import', './test/harness-resolve.mjs', `test/fixtures/${fixture}.mjs`], { cwd: new URL('..', import.meta.url), env, encoding: 'utf8', windowsHide: true, timeout: 45000 })
    if (result.status !== 0) process.stderr.write(`${result.stderr}\n${result.stdout}\n${result.error?.message ?? ''}\n`)
    assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}\n${result.error?.message ?? ''}`)
  } finally {
    assert.equal(dirname(home), resolve(tmpdir()))
    assert(basename(home).startsWith('chatchat-worker-host-'))
    rmSync(home, { recursive: true, force: true, maxRetries: 12, retryDelay: 100 })
  }
})
