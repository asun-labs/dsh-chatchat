import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { createRequire, builtinModules } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const commit = 'aaec2627345edf09d6b53cc429183264a43d78b9'
const args = process.argv.slice(2)
const option = name => args[args.indexOf(name) + 1]
assert(args.includes('--workdir'), 'Pass --workdir pointing to a disposable verification directory')
const workdir = path.resolve(option('--workdir'))
const offline = args.includes('--offline')
assert(!workdir.includes('\n'))
await mkdir(workdir, { recursive: true })
const toolsDirectory = path.join(workdir, 'tools')
const format = args.includes('--format') ? option('--format') : 'cjs'
assert(['esm', 'cjs'].includes(format))
const requireTool = createRequire(path.join(toolsDirectory, 'package.json'))
const esbuild = requireTool('esbuild')
const artifacts = path.join(toolsDirectory, 'artifacts')
const sourceDirectory = path.join(workdir, 'source')
await mkdir(artifacts, { recursive: true })
const reportFile = path.join(workdir, 'report.json')
const previous = existsSync(reportFile) ? JSON.parse(await readFile(reportFile, 'utf8')) : {}
assert(!previous.commit || previous.commit === commit, 'Do not mix source revisions')
const report = { ...previous, commit, node: process.version, format, started: new Date().toISOString(), builds: previous.builds ?? {}, sources: previous.sources ?? {}, checks: [], probeHistory: [...(previous.probeHistory ?? []), ...(previous.checks?.length ? [{ format: previous.format ?? 'esm', checks: previous.checks }] : [])] }
const treeFile = path.join(workdir, 'tree.json')
if (!existsSync(treeFile)) {
  assert(!offline, 'Offline verification needs the cached tree.json')
  const response = await fetch(`https://api.github.com/repos/stablyai/orca/git/trees/${commit}?recursive=1`, { signal: AbortSignal.timeout(90000) })
  assert(response.ok, `tree download: ${response.status}`)
  await writeFile(treeFile, await response.text())
}
const tree = JSON.parse(await readFile(treeFile, 'utf8'))
assert(!tree.truncated, 'The source tree must be complete')
report.treeSha = tree.sha
report.tools = {}
for (const name of ['esbuild', 'zod', 'ws', 'tweetnacl', 'proper-lockfile', 'smol-toml', '@xterm/headless', '@xterm/addon-serialize', '@xterm/addon-unicode11', 'node-pty']) {
  const manifest = path.join(toolsDirectory, 'node_modules', name, 'package.json')
  if (existsSync(manifest)) report.tools[name] = JSON.parse(await readFile(manifest, 'utf8')).version
}
const files = new Map(tree.tree.filter(item => item.type === 'blob').map(item => [item.path, item]))
const pending = new Map()
let active = 0
const waiters = []
async function source(filename) {
  if (pending.has(filename)) return pending.get(filename)
  const promise = (async () => {
    assert(files.has(filename), `Unknown source: ${filename}`)
    assert(!filename.startsWith('/') && !filename.split('/').includes('..'), 'Source paths must stay inside the extraction directory')
    const filenameOnDisk = path.join(sourceDirectory, filename)
    let content
    if (existsSync(filenameOnDisk)) content = await readFile(filenameOnDisk)
    else {
      assert(!offline, `Missing offline source: ${filename}`)
      if (active >= 12) await new Promise(resolve => waiters.push(resolve))
      active++
      try {
        let lastError
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const response = await fetch(`https://raw.githubusercontent.com/stablyai/orca/${commit}/${filename}`, { signal: AbortSignal.timeout(45000) })
            assert(response.ok, `source download ${filename}: ${response.status}`)
            content = Buffer.from(await response.arrayBuffer())
            break
          } catch (error) { lastError = error }
        }
        if (!content) throw lastError
        await mkdir(path.dirname(filenameOnDisk), { recursive: true })
        await writeFile(filenameOnDisk, content)
      } finally { active--; waiters.shift()?.() }
    }
    const blob = createHash('sha1').update(`blob ${content.length}\0`).update(content).digest('hex')
    assert.equal(blob, files.get(filename).sha, `Unmodified Git blob: ${filename}`)
    report.sources[filename] = { gitBlob: blob, sha256: createHash('sha256').update(content).digest('hex') }
    return content.toString('utf8')
  })()
  pending.set(filename, promise)
  return promise
}

function resolveSource(specifier, importer) {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(importer), specifier))
  return [base, base + '.ts', base + '.tsx', base + '.js', base + '/index.ts', base + '/index.tsx'].find(filename => files.has(filename))
}

async function bundle(name, entry, { maxFiles = 450 } = {}) {
  const loaded = new Set()
  const external = new Set()
  const errors = []
  const outfile = path.join(artifacts, name + (format === 'cjs' ? '.cjs' : '.mjs'))
  const plugin = {
    name: 'pinned-orca-source',
    setup(build) {
      build.onResolve({ filter: /.*/ }, async args => {
        if (args.kind === 'entry-point') return { path: entry, namespace: 'orca' }
        if (args.namespace !== 'orca') return
        if (args.path.startsWith('.') || args.path === '@orca/process-host' || args.path.startsWith('@orca/process-host/')) {
          let filename
          if (args.path === '@orca/process-host' || args.path.startsWith('@orca/process-host/')) {
            filename = 'src/packages/process-host/src/' + (args.path === '@orca/process-host' ? 'run-process' : args.path.slice('@orca/process-host/'.length)) + '.ts'
          } else filename = resolveSource(args.path, args.importer)
          if (!filename) return { errors: [{ text: `Unresolved ${args.path} from ${args.importer}` }] }
          return { path: filename, namespace: 'orca' }
        }
        external.add(args.path)
        if (args.path.startsWith('node:') || builtinModules.includes(args.path)) return { path: args.path, external: true }
        // Only explicitly provisioned npm dependencies may be used. Electron and app aliases fail here.
        try { requireTool.resolve(args.path) } catch { return { errors: [{ text: `Unprovisioned runtime dependency ${args.path} from ${args.importer}` }] } }
        return { path: args.path, external: true }
      })
      build.onLoad({ filter: /.*/, namespace: 'orca' }, async args => {
        loaded.add(args.path)
        if (loaded.size > maxFiles) return { errors: [{ text: `Extraction budget ${maxFiles} exceeded at ${args.path}` }] }
        return { contents: await source(args.path), loader: args.path.endsWith('.tsx') ? 'tsx' : args.path.endsWith('.json') ? 'json' : 'ts' }
      })
    }
  }
  try {
    const result = await esbuild.build({ entryPoints: [entry], outfile, bundle: true, platform: 'node', format, target: 'node22', plugins: [plugin], logLevel: 'silent', metafile: true })
    await writeFile(path.join(artifacts, name + '.meta.json'), JSON.stringify(result.metafile, null, 2))
  } catch (error) {
    errors.push(...(error.errors ?? [{ text: String(error) }]).map(item => item.text))
  }
  report.builds[name] = { entry, format, result: errors.length ? 'blocked' : 'passed', runtimeSourceFiles: loaded.size, external: [...external].sort(), errors: errors.slice(0, 25) }
  console.log(JSON.stringify({ build: name, ...report.builds[name] }))
  return errors.length ? null : pathToFileURL(outfile).href
}

const entries = {
  process: 'src/packages/process-host/src/run-process.ts',
  'pi-turns': 'src/main/pi/rpc/rpc-turns.ts',
  'pi-launch': 'src/main/pi/rpc/launch/rpc-launch.ts',
  'jsonl-peer': 'src/main/jsonl-rpc/peer.ts',
  'remote-connection': 'src/shared/remote-runtime/pairing/paired-runtime-connection.ts',
  'remote-socket': 'src/shared/remote-runtime/remote-runtime-passthrough-socket.ts',
  'remote-primitives': 'src/shared/remote-runtime/e2ee/node/paired-e2ee-node-primitives.ts',
  'remote-handshake': 'src/shared/remote-runtime/e2ee/paired-e2ee-client-handshake.ts',
  'remote-v2-client': 'src/shared/remote-runtime/e2ee/paired-e2ee-v2-client-session.ts',
  'remote-v2-server': 'src/main/runtime/rpc/mobile/e2ee/mobile-e2ee-v2-desktop-session.ts',
  'terminal-emulator': 'src/main/daemon/emulation/headless-emulator.ts',
  'pi-adapter': 'src/main/pi/rpc/rpc-session-adapter.ts',
  'terminal-host': 'src/main/daemon/terminal-host/terminal-host.ts'
}
const selection = args.includes('--only') ? option('--only').split(',') : Object.keys(entries)
const modules = {}
try {
  await source('LICENSE')
  await source('src/packages/process-host/package.json')
  for (const name of selection) {
    assert(entries[name], `Unknown probe ${name}`)
    modules[name] = await bundle(name, entries[name], { maxFiles: args.includes('--max-files') ? Number(option('--max-files')) : 1000 })
    await writeFile(path.join(workdir, 'report.json'), JSON.stringify(report, null, 2))
  }
  if (args.includes('--native')) {
    for (const filename of files.keys()) {
      if (filename.startsWith('native/orca-terminal-host/')) await source(filename)
    }
    console.log('Native source staged: ' + path.join(sourceDirectory, 'native/orca-terminal-host'))
  }
  if (args.includes('--probes')) {
    const { runProbes } = await import('./probes.mjs')
    await runProbes({ modules, report, workdir, source, requireTool, bundle, files })
  }
  if (Object.values(modules).some(value => value === null) && !args.includes('--allow-blocked')) process.exitCode = 1
} finally {
  report.finished = new Date().toISOString()
  await writeFile(path.join(workdir, 'report.json'), JSON.stringify(report, null, 2))
  console.log(`Evidence: ${path.join(workdir, 'report.json')}`)
}
