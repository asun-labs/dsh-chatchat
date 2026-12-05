import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { getRuntimeStatus, stopRuntime } from '../lib/core/dist/runtime/client.js'
import { pidAlive } from '../lib/core/dist/home-lock.js'

// 父级 watchdog 可能终止 fixture，独立 Core 终端必须在同一个外层清理边界收束。
export async function cleanupNativeFixture(home, {
  status = getRuntimeStatus, stop = stopRuntime, alive = pidAlive, now = Date.now, pause = delay,
} = {}) {
  if (dirname(home) !== resolve(tmpdir()) || !basename(home).startsWith('chatchat-native-team-')) throw new Error('Invalid fixture cleanup path')
  const marker = join(home, 'terminal-probe-requested'), scopes = [], errors = []
  if (existsSync(marker)) {
    try {
      if (readFileSync(marker, 'utf8') !== 'standalone-core-terminal-v1\n') throw new Error('Unknown terminal fixture marker')
      scopes.push({ home: join(home, 'data', 'dsh-chatchat', 'runtime', 'terminal'), terminal: true })
    } catch (error) { errors.push(error) }
  }
  scopes.push({ home: join(home, 'runtime'), terminal: false })
  const deadline = now() + 15000
  for (const scope of scopes) {
    try {
      const inside = relative(realpathSync(home), realpathSync(scope.home))
      if (!inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw new Error('Runtime scope escaped its fixture Home')
      const found = await status({ home: scope.home })
      const records = scope.terminal && found.role === 'detached' ? Object.values(found.services ?? {}) : [found]
      if (!records.length) throw new Error('The fixture runtime has no authenticated status')
      const pids = new Set()
      for (const record of records) {
        if (!(scope.terminal ? ['runtime', 'holder', 'worker'].includes(record.role) : record.role === 'team')) throw new Error('Unexpected fixture service role')
        if (!Number.isSafeInteger(record.pid) || record.pid <= 0 || record.pid === process.pid) throw new Error('Invalid fixture runtime PID')
        if (record.terminals !== undefined && !Array.isArray(record.terminals)) throw new Error('Invalid fixture terminal status')
        for (const pid of [record.pid, record.holderPid, record.workerPid, ...(record.terminals ?? []).map(value => value.pid)]) {
          if (pid === undefined) continue
          if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) throw new Error('Invalid fixture runtime PID')
          pids.add(pid)
        }
      }
      await stop({ home: scope.home })
      while ([...pids].some(alive) && now() < deadline) await pause(30)
      if ([...pids].some(alive)) throw new Error(`The owned ${scope.terminal ? 'Core terminal' : 'native team'} scope did not stop`)
    } catch (error) {
      if (!scope.terminal && ['ENOENT', 'ECONNREFUSED', 'ECONNRESET', 'EPIPE'].includes(error.code)) continue
      errors.push(error)
    }
  }
  if (errors.length) throw new AggregateError(errors, 'Native fixture cleanup failed')
}

async function main() {
  const installation = process.env.CHATCHAT_TEST_INSTALLATION_ANCHOR
  if (!installation || !isAbsolute(installation)) throw new Error('Set CHATCHAT_TEST_INSTALLATION_ANCHOR to an installed DSH package.json; this test never discovers another checkout')
  if (!process.env.SEAL_TEST_CHROMIUM) throw new Error('Set SEAL_TEST_CHROMIUM to an installed Chromium executable')
  if (process.env.CHATCHAT_TEST_PLUGIN_ROOT && !isAbsolute(process.env.CHATCHAT_TEST_PLUGIN_ROOT)) throw new Error('CHATCHAT_TEST_PLUGIN_ROOT must name an absolute installed plugin root')
  if (process.env.CHATCHAT_TEST_MOBILE_CLIENT && !isAbsolute(process.env.CHATCHAT_TEST_MOBILE_CLIENT)) throw new Error('CHATCHAT_TEST_MOBILE_CLIENT must name an absolute test runner')
  const temporaryRoot = resolve(tmpdir()), home = mkdtempSync(join(temporaryRoot, 'chatchat-native-team-'))
  const executable = process.env.CHATCHAT_TEST_ELECTRON ?? process.execPath
  const env = Object.fromEntries(['SystemRoot', 'WINDIR', 'ComSpec', 'PATH', 'PATHEXT'].filter(key => process.env[key]).map(key => [key, process.env[key]]))
  // Native model discovery must not find the maintainer's real CLI installations.
  env.PATH = [dirname(executable), ...(process.platform === 'win32' ? [join(env.SystemRoot, 'System32')] : ['/usr/bin', '/bin'])].join(process.platform === 'win32' ? ';' : ':')
  for (const key of ['HOME', 'USERPROFILE']) env[key] = home
  for (const key of ['APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME']) {
    env[key] = join(home, key.toLowerCase())
    mkdirSync(env[key], { recursive: true })
  }
  Object.assign(env, {
    DSH_HOME: join(home, 'data'), DSH_DESKTOP_NEXT_HOME: join(home, 'data'), DSH_TELEMETRY_DISABLED: '1',
    CHATCHAT_TEST_TEAM_HOME: home, CHATCHAT_TEST_INSTALLATION_ANCHOR: installation,
    SEAL_TEST_CHROMIUM: process.env.SEAL_TEST_CHROMIUM,
    ...(process.env.CHATCHAT_TEST_PLUGIN_ROOT ? { CHATCHAT_TEST_PLUGIN_ROOT: process.env.CHATCHAT_TEST_PLUGIN_ROOT } : {}),
    ...(process.env.CHATCHAT_TEST_ELECTRON ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
    ...(process.env.CHATCHAT_TEST_MOBILE_CLIENT ? {
      CHATCHAT_TEST_MOBILE_CLIENT: process.env.CHATCHAT_TEST_MOBILE_CLIENT,
      CHATCHAT_TEST_MOBILE_OPTIONS: process.env.CHATCHAT_TEST_MOBILE_OPTIONS ?? '',
    } : {}),
  })
  const fixture = fileURLToPath(new URL('../test/fixtures/native-team-service.mjs', import.meta.url))
  const result = spawnSync(executable, [fixture], { cwd: home, env, windowsHide: true, encoding: 'utf8', timeout: 90000, maxBuffer: 1024 * 1024 })
  let cleanupError
  try { await cleanupNativeFixture(home) } catch (error) { cleanupError = error }
  const redact = text => (text ?? '').replace(/([?&]token=)[\w-]+/g, '$1<redacted>')
  process.stdout.write(redact(result.stdout))
  process.stderr.write(redact(result.stderr))
  if (result.error || result.status !== 0 || cleanupError) {
    console.error(`Native team evidence retained at ${home}`)
    if (result.error) console.error(result.error)
    if (cleanupError) console.error(cleanupError)
    process.exitCode = result.status || 1
  } else {
    const evidence = JSON.parse(readFileSync(join(home, 'evidence.json'), 'utf8'))
    if (!evidence.nativeGroupCompletedWithoutUI || !evidence.sameGeneration || !evidence.nativeComposer) throw new Error('Incomplete native team evidence')
    if (dirname(home) !== temporaryRoot || !basename(home).startsWith('chatchat-native-team-')) throw new Error('Invalid fixture cleanup path')
    rmSync(home, { recursive: true, force: true, maxRetries: 8 })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
