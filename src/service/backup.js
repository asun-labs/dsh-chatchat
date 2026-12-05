import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { chmod, cp, lstat, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { homeLock } from '../core/home-lock.js'
import { within } from '../core/folders.js'

const absolute = (value, key) => {
  if (typeof value !== 'string' || !isAbsolute(value) || value.includes('\0')) throw new Error(`An absolute ${key} is required`)
  return resolve(value)
}
const optionalStat = async path => { try { return await lstat(path) } catch (error) { if (error.code !== 'ENOENT') throw error } }
const skipTeam = path => path === 'runtime' || path === 'state.lock' || path === 'state.lock.lease' || path.startsWith('state.lock.tmp-') || path.startsWith('state.lock.lease.tmp-')
const compare = (a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0

async function inventory(roots) {
  const files = [], directories = []
  async function visit(root, path, label, skip) {
    if (skip?.(path)) return
    const file = path ? join(root, path) : root, info = await lstat(file)
    const name = [label, path.split(/[\\/]/u).join('/')].filter(Boolean).join('/')
    if (info.isSymbolicLink()) throw new Error(`A symbolic link cannot be included in the team snapshot: ${name}`)
    if (info.isDirectory()) {
      if (name) directories.push(name)
      for (const entry of (await readdir(file)).sort()) await visit(root, path ? join(path, entry) : entry, label, skip)
    } else if (info.isFile()) {
      const hash = createHash('sha256')
      let bytes = 0
      for await (const chunk of createReadStream(file)) { hash.update(chunk); bytes += chunk.length }
      files.push({ path: name, bytes, sha256: hash.digest('hex') })
    } else throw new Error(`Unsupported team snapshot entry: ${name}`)
  }
  for (const { root, label, skip } of roots) await visit(root, '', label, skip)
  return { files: files.sort(compare), directories: directories.sort() }
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const summary = (directory, manifest) => ({ directory, version: manifest.version, createdAt: manifest.createdAt, files: manifest.files.length, bytes: manifest.files.reduce((sum, file) => sum + file.bytes, 0) })

export async function verifyTeamBackup(directory) {
  directory = absolute(directory, 'backupDirectory')
  const marker = join(directory, 'manifest.json')
  if ((await lstat(directory)).isSymbolicLink() || (await lstat(marker)).isSymbolicLink()) throw new Error('Invalid snapshot manifest')
  const manifest = JSON.parse(await readFile(marker, 'utf8'))
  if (![1, 2].includes(manifest?.version)) throw new Error('Unsupported team snapshot version')
  const roots = manifest.version === 1 ? ['team', 'sessions'] : ['team', 'sessions', 'attachments']
  const validPath = path => typeof path === 'string' && roots.includes(path.split('/')[0]) && path.split('/').every(part => part !== '.' && part !== '..' && part !== '' && !/[\\\0]/u.test(part))
  if (typeof manifest.createdAt !== 'string' || !Number.isFinite(Date.parse(manifest.createdAt)) || !Array.isArray(manifest.files) || !Array.isArray(manifest.directories)
    || manifest.files.some(file => !file || !validPath(file.path) || !Number.isSafeInteger(file.bytes) || file.bytes < 0 || !/^[a-f0-9]{64}$/u.test(file.sha256))
    || manifest.directories.some(path => !validPath(path))) throw new Error('Invalid snapshot manifest')
  const contents = await inventory([{ root: directory, label: '', skip: path => path === 'manifest.json' }])
  if (!same(contents.files, manifest.files) || !same(contents.directories, manifest.directories)) throw new Error('Snapshot contents do not match the manifest')
  return summary(directory, manifest)
}

export async function backupTeamService(options) {
  const teamHome = absolute(options?.teamHome, 'teamHome'), dshHome = absolute(options?.dshHome, 'dshHome')
  const requested = absolute(options?.backupDirectory, 'backupDirectory')
  if (within(requested, dshHome) || within(requested, teamHome)) throw new Error('The backup destination must be outside both source homes')
  const directory = join(await realpath(dirname(requested)), basename(requested))
  const sources = [await realpath(teamHome), await realpath(dshHome)]
  if (sources.some(source => within(directory, source))) throw new Error('The backup destination must be outside both source homes')
  if (await optionalStat(directory)) throw new Error('The backup destination already exists')
  const lock = homeLock(join(teamHome, 'state.lock'))
  let stage
  try {
    if (lock.claim() !== undefined) throw new Error('Stop the current team Host before creating a snapshot')
    const roots = [{ root: teamHome, label: 'team', skip: skipTeam }]
    const sessions = join(dshHome, 'sessions')
    if (await optionalStat(sessions)) roots.push({ root: sessions, label: 'sessions' })
    const attachments = join(dshHome, 'attachments')
    if (await optionalStat(attachments)) roots.push({ root: attachments, label: 'attachments' })
    const before = await inventory(roots)
    if (!before.files.some(file => file.path === 'team/state.json')) throw new Error('The team snapshot requires an existing state.json')
    stage = await mkdtemp(join(dirname(directory), '.chatchat-backup-'))
    await chmod(stage, 0o700)
    for (const { root, label, skip } of roots) await cp(root, join(stage, label), { recursive: true, dereference: false, verbatimSymlinks: true, filter: source => !skip?.(relative(root, source)) })
    const copied = await inventory(roots.map(({ label }) => ({ root: join(stage, label), label })))
    if (!lock.owns() || !same(before, copied) || !same(before, await inventory(roots))) throw new Error('Team data changed during snapshot; the snapshot was not published')
    const manifest = { version: 2, createdAt: new Date().toISOString(), source: { teamHome, dshHome }, retainedRuntime: join(teamHome, 'runtime'), ...copied }
    await writeFile(join(stage, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    await verifyTeamBackup(stage)
    if (await optionalStat(directory)) throw new Error('The backup destination already exists')
    if (!lock.owns()) throw new Error('Team writer ownership changed during snapshot; the snapshot was not published')
    await rename(stage, directory)
    stage = undefined
    return summary(directory, manifest)
  } finally {
    lock.release()
    if (stage) {
      if (dirname(stage) !== dirname(directory) || !basename(stage).startsWith('.chatchat-backup-')) throw new Error('Invalid snapshot staging directory')
      await rm(stage, { recursive: true, force: true, maxRetries: 5 })
    }
  }
}

// Restore data only. Starting a Host may resume saved work and is a separate action.
export async function restoreTeamBackup(options) {
  const source = absolute(options?.backupDirectory, 'backupDirectory')
  const requested = absolute(options?.restoreDirectory, 'restoreDirectory')
  const overlaps = (a, b) => within(a, b) || within(b, a)
  if (overlaps(source, requested)) throw new Error('The restore destination must not overlap the snapshot')
  const canonicalSource = await realpath(source)
  const parent = await realpath(dirname(requested)), directory = join(parent, basename(requested))
  if (overlaps(canonicalSource, directory)) throw new Error('The restore destination must not overlap the snapshot')
  if (await optionalStat(directory)) throw new Error('The restore destination already exists')

  await verifyTeamBackup(source)
  const marker = join(source, 'manifest.json'), original = await readFile(marker)
  if (!original.equals(await readFile(marker))) throw new Error('Snapshot manifest changed during restore')
  const manifest = JSON.parse(original)
  if (!manifest.files.some(file => file.path === 'team/state.json')) throw new Error('The team snapshot requires an existing state.json')
  const reserved = path => path.startsWith('team/') && skipTeam(path.slice('team/'.length).split('/')[0])
  if (manifest.files.some(file => reserved(file.path)) || manifest.directories.some(reserved)) throw new Error('Runtime and lock ownership cannot be restored from a snapshot')

  let stage
  try {
    stage = await mkdtemp(join(parent, '.chatchat-restore-'))
    await chmod(stage, 0o700)
    for (const name of await readdir(source)) await cp(join(source, name), join(stage, name), { recursive: true, dereference: false, verbatimSymlinks: true, force: false, errorOnExist: true })
    await verifyTeamBackup(stage)
    if (!original.equals(await readFile(join(stage, 'manifest.json')))) throw new Error('Snapshot manifest changed during restore')
    await verifyTeamBackup(source)
    if (!original.equals(await readFile(marker))) throw new Error('Snapshot manifest changed during restore')
    if (await realpath(dirname(requested)) !== parent) throw new Error('The restore destination parent changed')
    if (await optionalStat(directory)) throw new Error('The restore destination already exists')
    await rename(stage, directory)
    stage = undefined
    return { ...summary(directory, manifest), teamHome: join(directory, 'team'), dshHome: directory }
  } finally {
    if (stage) {
      if (dirname(stage) !== parent || !basename(stage).startsWith('.chatchat-restore-')) throw new Error('Invalid restore staging directory')
      await rm(stage, { recursive: true, force: true, maxRetries: 5 })
    }
  }
}
