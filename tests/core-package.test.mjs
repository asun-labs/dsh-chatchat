import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { installCore, verifyCore } from '../scripts/core-package.mjs'

const root = new URL('..', import.meta.url)
const pin = JSON.parse(readFileSync(new URL('chatchat.lock.json', root), 'utf8'))

test('the renamed ChatChat artifact resolves its runtime exports without the old package name', () => {
  assert.equal(pin.name, 'chatchat')
  const fixture = mkdtempSync(join(tmpdir(), 'chatchat-package-name-'))
  try {
    cpSync(new URL('lib/core', root), join(fixture, 'node_modules/chatchat'), { recursive: true })
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', `
      import assert from 'node:assert/strict'
      import { existsSync, readFileSync } from 'node:fs'
      const manifest = JSON.parse(readFileSync(new URL(import.meta.resolve('chatchat/package.json')), 'utf8'))
      assert.equal(manifest.name, 'chatchat')
      const runtime = await import('chatchat/runtime')
      const native = await import('chatchat/runtime/native')
      assert.equal(typeof runtime.connectRuntime, 'function')
      assert.equal(typeof runtime.startRuntime, 'function')
      assert.equal(typeof native.packagedPtyBinary, 'function')
      if (process.platform === 'win32') assert(existsSync(native.packagedPtyBinary()))
      assert.throws(() => import.meta.resolve('chatchat-core/package.json'), { code: 'ERR_MODULE_NOT_FOUND' })
    `], { cwd: fixture, encoding: 'utf8', windowsHide: true })
    assert.equal(result.status, 0, result.stderr || result.error?.message)
  } finally { rmSync(fixture, { recursive: true, force: true, maxRetries: 5 }) }
})

test('DSH uses the pinned standalone Core with no duplicate implementation', async () => {
  assert.deepEqual(verifyCore(), pin)
  const manifest = JSON.parse(readFileSync(new URL('lib/core/package.json', root), 'utf8'))
  assert.equal(manifest.name, pin.name)
  assert.equal(manifest.version, pin.version)
  assert.equal(manifest.dependencies, undefined)
  const build = JSON.parse(readFileSync(new URL('lib/core/dist/build-manifest.json', root), 'utf8'))
  const origin = JSON.parse(readFileSync(new URL('lib/core/source-origin.json', root), 'utf8'))
  const legacy = [...Object.keys(origin.files), 'src/local-agents/pi.js']
  const wrappers = readdirSync(new URL('src/core/', root), { recursive: true }).filter(name => name.endsWith('.js')).map(name => `src/${name.replaceAll('\\', '/')}`)
  assert.equal(legacy.length, 55, 'all historical adapter entries remain required')
  for (const source of legacy) {
    assert(build.sourceFiles.includes(source), source)
    assert(wrappers.includes(source), source)
  }
  for (const source of wrappers) {
    assert(build.sourceFiles.includes(source), source)
    const wrapper = new URL(source.replace(/^src\//, 'src/core/'), root)
    const code = readFileSync(wrapper, 'utf8')
    assert.match(code, /^export \* from '[.\/]+lib\/core\/dist\/[\w/.-]+'\r?\n$/)
    assert.equal(typeof await import(wrapper.href), 'object')
  }
  const before = globalThis.window
  const runtime = await import(new URL(manifest.exports['./runtime'], new URL('lib/core/', root)).href)
  assert.equal(typeof runtime.connectRuntime, 'function')
  assert.equal(typeof runtime.startRuntime, 'function')
  assert.equal(globalThis.window, before, 'importing the optional client must not initialize a terminal')
})

test('missing, stale and modified artifacts fail closed; a wrong archive never replaces the current Core', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'chatchat-pin-'))
  try {
    cpSync(new URL('chatchat.lock.json', root), join(fixture, 'chatchat.lock.json'))
    assert.throws(() => verifyCore({ root: fixture }), /Core artifact missing/)
    cpSync(new URL('lib/core', root), join(fixture, 'lib/core'), { recursive: true })
    assert.deepEqual(verifyCore({ root: fixture }), pin)
    const wrongArchive = join(fixture, 'wrong.tgz')
    writeFileSync(wrongArchive, 'wrong archive')
    assert.throws(() => installCore(wrongArchive, { root: fixture }), /SHA-256/)
    assert.deepEqual(verifyCore({ root: fixture }), pin)
    writeFileSync(join(fixture, 'chatchat.lock.json'), JSON.stringify({ ...pin, version: 'different' }))
    assert.throws(() => verifyCore({ root: fixture }), /does not match/)
    writeFileSync(join(fixture, 'chatchat.lock.json'), JSON.stringify(pin))
    writeFileSync(join(fixture, 'lib/core/dist/index.js'), 'changed artifact')
    assert.throws(() => verifyCore({ root: fixture }), /artifact changed/)
  } finally { rmSync(fixture, { recursive: true, force: true, maxRetries: 5 }) }
})
