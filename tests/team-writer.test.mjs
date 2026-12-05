import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { test } from 'node:test'

test('native DSH execution follows the same team writer boundary as storage and prompt admission', () => {
  const home = mkdtempSync(join(tmpdir(), 'chatchat-team-writer-'))
  try {
    const env = Object.fromEntries(['SystemRoot', 'WINDIR', 'ComSpec', 'PATH', 'PATHEXT'].filter(key => process.env[key]).map(key => [key, process.env[key]]))
    Object.assign(env, { HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TEMP: home, TMP: home, DSH_HOME: home, CLAUDE_CONFIG_DIR: home, CODEX_HOME: home, PI_CODING_AGENT_DIR: home, XDG_CONFIG_HOME: home, XDG_DATA_HOME: home, XDG_CACHE_HOME: home })
    const result = spawnSync(process.execPath, ['--import', './test/harness-resolve.mjs', 'test/fixtures/team-writer.mjs'], { cwd: new URL('..', import.meta.url), env, encoding: 'utf8', windowsHide: true, timeout: 30000 })
    assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}\n${result.error?.message ?? ''}`)
  } finally {
    assert.equal(dirname(home), resolve(tmpdir()))
    assert(basename(home).startsWith('chatchat-team-writer-'))
    rmSync(home, { recursive: true, force: true, maxRetries: 12, retryDelay: 100 })
  }
})
