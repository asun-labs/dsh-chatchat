import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isDeepStrictEqual } from 'node:util'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const json = file => JSON.parse(readFileSync(file, 'utf8'))
const inventory = directory => Object.fromEntries(readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
  const file = join(directory, entry.name)
  if (entry.isSymbolicLink()) throw new Error(`Core artifact contains a symbolic link: ${entry.name}`)
  return entry.isDirectory()
    ? Object.entries(inventory(file)).map(([name, hash]) => [`${entry.name}/${name}`, hash])
    : entry.name === '.artifact.json' ? [] : [[entry.name, digest(readFileSync(file))]]
}))

export function verifyCore({ root = project } = {}) {
  const pin = json(join(root, 'chatchat.lock.json'))
  const installed = join(root, 'lib/core')
  if (!existsSync(join(installed, '.artifact.json'))) throw new Error('Core artifact missing; run npm run core:install -- <chatchat tgz> before building')
  const receipt = json(join(installed, '.artifact.json'))
  if (receipt.name !== pin.name || receipt.version !== pin.version || receipt.sha256 !== pin.sha256) throw new Error('Core artifact does not match chatchat.lock.json')
  if (!isDeepStrictEqual(inventory(installed), receipt.files)) throw new Error('Core artifact changed; reinstall the pinned tgz')
  return pin
}

export function installCore(archive, { root = project } = {}) {
  const pin = json(join(root, 'chatchat.lock.json'))
  archive = resolve(archive)
  if (digest(readFileSync(archive)) !== pin.sha256) throw new Error('Core archive SHA-256 does not match chatchat.lock.json')
  const stage = mkdtempSync(join(tmpdir(), 'chatchat-install-'))
  try {
    execFileSync('tar', ['-xzf', archive, '--strip-components=1', '-C', stage], { windowsHide: true, stdio: 'pipe' })
    const source = stage
    const manifest = json(join(source, 'package.json'))
    if (manifest.name !== pin.name || manifest.version !== pin.version || Object.keys(manifest.dependencies ?? {}).length || Object.keys(manifest.peerDependencies ?? {}).length) throw new Error('Expected the pinned, dependency-free Core package')
    for (const file of ['dist/index.js', 'dist/client/index.js', 'LICENSE', 'NOTICE', 'source-origin.json']) {
      if (!existsSync(join(source, file))) throw new Error(`Core package is missing ${file}`)
    }
    writeFileSync(join(source, '.artifact.json'), JSON.stringify({ ...pin, files: inventory(source) }) + '\n')
    const output = resolve(root, 'lib/core')
    if (dirname(output) !== resolve(root, 'lib') || basename(output) !== 'core') throw new Error('Invalid Core output path')
    mkdirSync(dirname(output), { recursive: true })
    rmSync(output, { recursive: true, force: true })
    cpSync(source, output, { recursive: true })
    return verifyCore({ root })
  } finally {
    if (dirname(stage) !== resolve(tmpdir()) || !basename(stage).startsWith('chatchat-install-')) throw new Error('Invalid staging cleanup path')
    rmSync(stage, { recursive: true, force: true, maxRetries: 5 })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 3) throw new Error('Usage: npm run core:install -- <chatchat tgz>')
  console.log(JSON.stringify(installCore(process.argv[2])))
}
