import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

for (const worker of [false, true]) test(`native DSH loops route a mixed DSH/Codex/Claude/Pi group and keep private conversations separate (${worker ? 'worker' : 'embedded'})`, () => {
  const home = mkdtempSync(join(tmpdir(), 'chatchat-mixed-native-'))
  try {
    const env = Object.fromEntries(['SystemRoot', 'WINDIR', 'ComSpec', 'PATH', 'PATHEXT'].filter(key => process.env[key]).map(key => [key, process.env[key]]))
    Object.assign(env, { HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TEMP: home, TMP: home, DSH_HOME: join(home, 'dsh'), CLAUDE_CONFIG_DIR: join(home, 'claude'), CODEX_HOME: join(home, 'codex'), PI_CODING_AGENT_DIR: join(home, 'pi'), XDG_CONFIG_HOME: home, XDG_DATA_HOME: home, XDG_CACHE_HOME: home })
    if (worker) env.CHATCHAT_TEST_WORKER = '1'
    const result = spawnSync(process.execPath, ['--import', './test/harness-resolve.mjs', 'test/fixtures/mixed-group.mjs'], {
      cwd: fileURLToPath(new URL('..', import.meta.url)), env, encoding: 'utf8', windowsHide: true, timeout: 45000,
    })
    assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}\n${result.error?.message ?? ''}`)
  } finally { rmSync(home, { recursive: true, force: true, maxRetries: 5 }) }
})
