import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { agentAvatar, badgeOf, permissionsForEngine } from '../src/client/agent-routes.js'
import { ENGINES, engineOf, legacyRoute } from '../src/host/local-agents/engines.js'

test('Pi stays a separate explicit CLI route and only offers its supported permission preset', () => {
  assert.equal(ENGINES['local-pi-cli'].kind, 'pi')
  assert.equal(engineOf('local-pi-cli').command, 'pi')
  assert.equal(legacyRoute('pi-cli'), undefined)
  assert.deepEqual(badgeOf('local-pi-cli'), ['PI', 'violet'])
  assert(agentAvatar('local-pi-cli').image.startsWith('data:image/svg+xml'))
  const catalog = { defaultPreset: 'workspace-write', options: ['read-only', 'workspace-write', 'danger-full-access'].map(value => ({ value })) }
  assert.equal(permissionsForEngine('local-codex-cli', catalog), catalog)
  const pi = permissionsForEngine('local-pi-cli', catalog)
  assert.deepEqual(pi.options.map(option => option.value), ['danger-full-access'])
  assert.equal(pi.defaultPreset, 'workspace-write', 'a supported choice must not silently become the saved/default permission')
  assert.equal(catalog.options.length, 3)
})

test('DSH native LocalAgentAdapter invokes Pi processes with independent Bot and group sessions', () => {
  const home = mkdtempSync(join(tmpdir(), 'chatchat-pi-host-'))
  try {
    const env = Object.fromEntries(['SystemRoot', 'WINDIR', 'ComSpec', 'PATH', 'PATHEXT'].filter(key => process.env[key]).map(key => [key, process.env[key]]))
    Object.assign(env, { HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TEMP: home, TMP: home, DSH_HOME: join(home, 'dsh'), CLAUDE_CONFIG_DIR: join(home, 'claude'), CODEX_HOME: join(home, 'codex'), PI_CODING_AGENT_DIR: join(home, 'pi'), XDG_CONFIG_HOME: home, XDG_DATA_HOME: home, XDG_CACHE_HOME: home })
    const root = fileURLToPath(new URL('..', import.meta.url))
    const result = spawnSync(process.execPath, ['--import', './test/harness-resolve.mjs', 'test/fixtures/pi-host.mjs'], { cwd: root, env, encoding: 'utf8', windowsHide: true, timeout: 25000 })
    assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}\n${result.error?.message ?? ''}`)
  } finally { rmSync(home, { recursive: true, force: true, maxRetries: 5 }) }
})
