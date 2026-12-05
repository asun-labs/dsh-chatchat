import { build } from 'esbuild'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url)), patchRoot = join(root, 'integrations/dsh-desktop-next')
const source = process.env.CHATCHAT_TEST_DESKTOP_SOURCE, anchor = process.env.CHATCHAT_TEST_INSTALLATION_ANCHOR, executable = process.env.CHATCHAT_TEST_ELECTRON
for (const [key, value] of Object.entries({ CHATCHAT_TEST_DESKTOP_SOURCE: source, CHATCHAT_TEST_INSTALLATION_ANCHOR: anchor, CHATCHAT_TEST_ELECTRON: executable })) {
  if (!value || !isAbsolute(value)) throw new Error(`${key} must name an explicit absolute test installation or source path`)
}
const pin = JSON.parse(readFileSync(join(patchRoot, 'manifest.json'), 'utf8'))
const digest = data => createHash('sha256').update(data).digest('hex')
const patch = join(patchRoot, 'handover.patch')
if (digest(readFileSync(patch)) !== pin.sha256) throw new Error('The pinned desktop patch was modified')
for (const [name, sha] of Object.entries(pin.originalLfSha256)) {
  if (digest(readFileSync(join(source, name), 'utf8').replaceAll('\r\n', '\n')) !== sha) throw new Error(`The desktop source does not match ${pin.commit}: ${name}`)
}
if (JSON.parse(readFileSync(join(source, 'dsh-desktop-next/package.json'), 'utf8')).version !== pin.desktopVersion) throw new Error('Wrong Desktop source version')
const temporary = resolve(tmpdir()), home = mkdtempSync(join(temporary, 'chatchat-desktop-handover-')), stage = join(home, 'source'), output = join(home, 'build')
let passed = false
try {
  for (const name of ['dsh-desktop-next/src', 'dsh-plugin-desktop/src']) cpSync(join(source, name), join(stage, name), { recursive: true })
  for (const name of Object.keys(pin.originalLfSha256)) { mkdirSync(dirname(join(stage, name)), { recursive: true }); writeFileSync(join(stage, name), readFileSync(join(source, name), 'utf8').replaceAll('\r\n', '\n')) }
  const applied = spawnSync('git', ['-c', 'core.autocrlf=false', 'apply', patch], { cwd: stage, windowsHide: true, encoding: 'utf8', timeout: 15000 })
  if (applied.error || applied.status !== 0) throw applied.error ?? new Error(applied.stderr)
  mkdirSync(output)
  const packagedHostUrl = pathToFileURL(join(dirname(anchor), 'lib/host.js')).href
  const layout = { name: 'explicit-test-sdk-layout', setup(api) {
    api.onLoad({ filter: /(?:profiles|index)\.ts$/ }, args => {
      let text = readFileSync(args.path, 'utf8')
      if (args.path.endsWith(join('dsh-desktop-next', 'src', 'profiles.ts'))) text = text
        .replace("export const NEXT_PACKAGE = fileURLToPath(new URL('../package.json', import.meta.url))", `export const NEXT_PACKAGE = ${JSON.stringify(anchor)}`)
        .replace("const NEXT_BUNDLE_PATCH = fileURLToPath(new URL('../cordis.patch.yml', import.meta.url))", `const NEXT_BUNDLE_PATCH = ${JSON.stringify(join(dirname(anchor), 'cordis.patch.yml'))}`)
      else if (args.path.endsWith(join('dsh-desktop-next', 'src', 'host', 'index.ts'))) text = text.replace('disableAsarArchiveView(import.meta.url)', `disableAsarArchiveView(${JSON.stringify(packagedHostUrl)})`)
      else return
      return { contents: text, loader: 'ts', resolveDir: dirname(args.path) }
    })
  } }
  const entries = Object.fromEntries([['host', 'host/index.ts'], ['host-process', 'host-process.ts'], ['team-handover', 'team-handover.ts'], ['webserver', 'webserver.ts']].map(([name, entry]) => [name, join(stage, 'dsh-desktop-next/src', entry)]))
  await build({ entryPoints: entries, outdir: output, outExtension: { '.js': '.mjs' }, splitting: true, chunkNames: 'chunks/[name]-[hash]', bundle: true, packages: 'external', platform: 'node', format: 'esm', target: 'node24', plugins: [layout], logLevel: 'silent' })
  writeFileSync(join(output, 'sdk.mjs'), `import { createRequire, registerHooks } from 'node:module'; import { pathToFileURL } from 'node:url'; const sdk = createRequire(${JSON.stringify(anchor)}), anchor = ${JSON.stringify(pathToFileURL(anchor).href)}; const original = pathToFileURL(sdk.resolve('dsh-desktop-next/webserver')).href, replacement = new URL('./webserver.mjs', import.meta.url).href; registerHooks({ resolve(specifier, context, next) { if (specifier === original || specifier === 'dsh-desktop-next/webserver') return { url: replacement, shortCircuit: true }; const bare = !specifier.startsWith('.') && !specifier.startsWith('/') && !specifier.includes(':'); if (bare && specifier.startsWith('@deepseek-ai/')) return next(specifier, { ...context, parentURL: anchor }); try { return next(specifier, context) } catch(error) { if (!bare) throw error; return next(specifier, { ...context, parentURL: anchor }) } } });`)

  writeFileSync(join(output, 'entry.mjs'), `import './sdk.mjs'; const { main } = await import('./host.mjs'); await main();`)
  const env = Object.fromEntries(['SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT'].filter(key => process.env[key]).map(key => [key, process.env[key]]))
  env.PATH = [dirname(executable), ...(process.platform === 'win32' ? [join(env.SystemRoot, 'System32')] : ['/usr/bin', '/bin'])].join(process.platform === 'win32' ? ';' : ':')
  for (const key of ['HOME', 'USERPROFILE']) env[key] = home
  for (const key of ['APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PI_CODING_AGENT_DIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME']) { env[key] = join(home, key.toLowerCase()); mkdirSync(env[key], { recursive: true }) }
  Object.assign(env, { ELECTRON_RUN_AS_NODE: '1', DSH_TELEMETRY_DISABLED: '1', CHATCHAT_TEST_DESKTOP_HOME: home, CHATCHAT_TEST_DESKTOP_BUILD: output,
    CHATCHAT_TEST_DESKTOP_SERVICE: process.env.CHATCHAT_TEST_DESKTOP_SERVICE ?? '0', CHATCHAT_TEST_INSTALLATION_ANCHOR: anchor, CHATCHAT_TEST_PLUGIN_ROOT: process.env.CHATCHAT_TEST_PLUGIN_ROOT ?? root })
  const result = spawnSync(executable, ['--import', pathToFileURL(join(output, 'sdk.mjs')).href, join(root, 'test/fixtures/desktop-handover.mjs')], { cwd: home, env, windowsHide: true, encoding: 'utf8', timeout: 90000, maxBuffer: 2 * 1024 * 1024 })
  const redact = text => (text ?? '').replace(/([?&]token=)[\w-]+/gu, '$1<redacted>')
  process.stdout.write(redact(result.stdout)); process.stderr.write(redact(result.stderr))
  if (result.error || result.status !== 0) throw result.error ?? new Error('Desktop handover fixture failed')
  passed = true
} finally {
  if (passed) {
    if (dirname(home) !== temporary || !basename(home).startsWith('chatchat-desktop-handover-')) throw new Error('Invalid desktop fixture cleanup path')
    rmSync(home, { recursive: true, force: true, maxRetries: 8 })
  } else console.error(`Desktop handover evidence retained at ${home}`)
}
