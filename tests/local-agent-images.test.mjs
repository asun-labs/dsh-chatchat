import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

test('native CLI image serialization keeps durable Host attachments and image-only follow-ups', () => {
  const home = mkdtempSync(join(tmpdir(), 'chatchat-native-images-'))
  try {
    const env = Object.fromEntries(['DSH_HARNESS', 'SystemRoot', 'WINDIR', 'ComSpec', 'PATH', 'PATHEXT'].filter(key => process.env[key]).map(key => [key, process.env[key]]))
    Object.assign(env, { HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TEMP: home, TMP: home, DSH_HOME: join(home, 'dsh'), CLAUDE_CONFIG_DIR: join(home, 'claude'), CODEX_HOME: join(home, 'codex'), PI_CODING_AGENT_DIR: join(home, 'pi'), XDG_CONFIG_HOME: home, XDG_DATA_HOME: home, XDG_CACHE_HOME: home })
    const result = spawnSync(process.execPath, ['--import', './test/harness-resolve.mjs', 'test/fixtures/local-agent-images.mjs'], {
      cwd: fileURLToPath(new URL('..', import.meta.url)), env, encoding: 'utf8', windowsHide: true, timeout: 25000,
    })
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}\n${result.error?.message ?? ''}`)
  } finally { rmSync(home, { recursive: true, force: true, maxRetries: 5 }) }
})
