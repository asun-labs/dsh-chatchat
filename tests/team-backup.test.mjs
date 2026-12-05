import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync, symlinkSync, chmodSync, statSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { createHash } from 'node:crypto'
import childProcess from 'node:child_process'
import { backupTeamService, verifyTeamBackup } from '../src/service/backup.js'
import { startTeamService } from '../src/service/index.js'
import * as service from '../src/service/index.js'
import { serviceDescriptor } from '../src/service/profile.js'
import { serveTeamRuntime } from '../src/core/runtime/team.js'
import { homeLock } from '../src/core/home-lock.js'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'chatchat-backup-'))
  const options = { teamHome: join(root, 'data/team'), dshHome: join(root, 'data'), backupDirectory: join(root, 'backup') }
  mkdirSync(options.teamHome, { recursive: true })
  mkdirSync(join(options.dshHome, 'sessions'), { recursive: true })
  writeFileSync(join(options.teamHome, 'state.json'), '{"version":1,"unknown":{"preserved":true}}')
  writeFileSync(join(options.dshHome, 'sessions', 'native.jsonl.zstd'), Buffer.from([0, 255, 12, 1]))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }))
  return options
}

test('offline snapshot preserves unknown team fields, private data and native bytes without copying live Runtime', async t => {
  const options = fixture(t)
  mkdirSync(join(options.teamHome, 'memory'))
  mkdirSync(join(options.teamHome, 'runtime'))
  writeFileSync(join(options.teamHome, 'memory', 'MEMORY.md'), 'original memory')
  chmodSync(join(options.teamHome, 'memory', 'MEMORY.md'), 0o700)
  writeFileSync(join(options.teamHome, 'secrets.json'), '{"fake":"fixture-only"}')
  writeFileSync(join(options.teamHome, 'runtime', 'holder.json'), 'independent process identity')
  const result = await backupTeamService(options)
  assert.equal(result.directory, options.backupDirectory)
  assert.equal(result.files, 4)
  assert.deepEqual(readFileSync(join(options.backupDirectory, 'team/state.json')), readFileSync(join(options.teamHome, 'state.json')))
  assert.deepEqual(readFileSync(join(options.backupDirectory, 'sessions/native.jsonl.zstd')), Buffer.from([0, 255, 12, 1]))
  assert.equal(existsSync(join(options.backupDirectory, 'team/runtime')), false)
  assert.equal(existsSync(join(options.backupDirectory, 'team/state.lock')), false)
  assert.equal(existsSync(join(options.teamHome, 'state.lock')), false)
  if (process.platform !== 'win32') {
    assert.equal(statSync(options.backupDirectory).mode & 0o777, 0o700)
    assert.equal(statSync(join(options.backupDirectory, 'team/memory/MEMORY.md')).mode & 0o777, 0o700)
  }
  assert.equal(readFileSync(join(options.teamHome, 'runtime/holder.json'), 'utf8'), 'independent process identity')
  assert.deepEqual(await verifyTeamBackup(options.backupDirectory), result)
})

test('a live writer prevents snapshot and is never displaced', async t => {
  const options = fixture(t), owner = homeLock(join(options.teamHome, 'state.lock'))
  assert.equal(owner.claim(), undefined)
  t.after(() => owner.release())
  const before = readFileSync(join(options.teamHome, 'state.lock'))
  await assert.rejects(backupTeamService(options), /Stop the current team Host/)
  assert.deepEqual(readFileSync(join(options.teamHome, 'state.lock')), before)
  assert.equal(existsSync(options.backupDirectory), false)
})

test('version two snapshots retain exact Native attachment bytes and version one remains read-only verifiable', async t => {
  const options = fixture(t), attachments = join(options.dshHome, 'attachments', 'v1', 'objects')
  mkdirSync(attachments, { recursive: true })
  const bytes = Buffer.from([0, 255, 12, 1, 0])
  writeFileSync(join(attachments, 'immutable-file'), bytes)
  const result = await backupTeamService(options)
  assert.equal(result.version, 2)
  assert.deepEqual(readFileSync(join(options.backupDirectory, 'attachments/v1/objects/immutable-file')), bytes)
  assert.deepEqual(await verifyTeamBackup(options.backupDirectory), result)
  const legacy = fixture(t)
  await backupTeamService(legacy)
  const path = join(legacy.backupDirectory, 'manifest.json'), value = JSON.parse(readFileSync(path, 'utf8'))
  value.version = 1; value.legacyUnknownField = { preserve: true }
  const original = JSON.stringify(value)
  writeFileSync(path, original)
  assert.equal((await verifyTeamBackup(legacy.backupDirectory)).version, 1)
  assert.equal(readFileSync(path, 'utf8'), original)
})

test('a backup never overwrites an existing destination or nests under its sources', async t => {
  const options = fixture(t)
  mkdirSync(options.backupDirectory)
  writeFileSync(join(options.backupDirectory, 'mine'), 'preserve')
  await assert.rejects(backupTeamService(options), /already exists/)
  assert.equal(readFileSync(join(options.backupDirectory, 'mine'), 'utf8'), 'preserve')
  for (const backupDirectory of [options.dshHome, join(options.dshHome, 'other'), join(options.teamHome, 'backup'), join(options.teamHome, '..backup')]) {
    await assert.rejects(backupTeamService({ ...options, backupDirectory }), /outside/)
  }
  await assert.rejects(backupTeamService({ ...options, backupDirectory: 'relative' }), /absolute/)
})

test('copy failure or changing source never publishes a valid snapshot or keeps the writer lock', async t => {
  const options = fixture(t), original = fs.cp
  try {
    fs.cp = async () => { throw new Error('copy fixture failure') }
    syncBuiltinESMExports()
    await assert.rejects(backupTeamService(options), /copy fixture failure/)
    assert.equal(existsSync(options.backupDirectory), false)
    assert.equal(existsSync(join(options.teamHome, 'state.lock')), false)
    fs.cp = async (...args) => {
      await original(...args)
      writeFileSync(join(options.teamHome, 'state.json'), '{"version":1,"changed":true}')
    }
    syncBuiltinESMExports()
    await assert.rejects(backupTeamService(options), /changed during snapshot/)
    assert.equal(existsSync(options.backupDirectory), false)
    assert.equal(existsSync(join(options.teamHome, 'state.lock')), false)
    assert.equal(JSON.parse(readFileSync(join(options.teamHome, 'state.json'), 'utf8')).changed, true)
    assert.deepEqual(readdirSync(join(options.backupDirectory, '..')).filter(name => name.startsWith('.chatchat-backup-')), [])
  } finally { fs.cp = original; syncBuiltinESMExports() }
})

test('losing the writer lease during final verification refuses publication and preserves the new marker', async t => {
  const options = fixture(t), original = fs.readFile, marker = join(options.teamHome, 'state.lock')
  const replacement = '{"pid":999,"host":"fixture-other","token":"new-owner"}'
  try {
    fs.readFile = async (...args) => {
      const contents = await original(...args)
      if (String(args[0]).endsWith('manifest.json')) writeFileSync(marker, replacement)
      return contents
    }
    syncBuiltinESMExports()
    await assert.rejects(backupTeamService(options), /ownership changed/)
    assert.equal(existsSync(options.backupDirectory), false)
    assert.equal(readFileSync(marker, 'utf8'), replacement)
  } finally { fs.readFile = original; syncBuiltinESMExports() }
})

test('absent native history is valid and a destination parent junction cannot bypass containment checks', async t => {
  const options = fixture(t)
  rmSync(join(options.dshHome, 'sessions'), { recursive: true })
  assert.equal((await backupTeamService(options)).files, 1)
  const alias = join(options.backupDirectory, '..', 'alias')
  symlinkSync(options.teamHome, alias, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(backupTeamService({ ...options, backupDirectory: join(alias, 'hidden-backup') }), /outside/)
  assert.equal(existsSync(join(options.teamHome, 'hidden-backup')), false)
})

test('requested startup backup is validated before any Native Host is launched', async t => {
  const options = fixture(t), runtimeHome = join(options.backupDirectory, '..', 'runtime')
  mkdirSync(options.backupDirectory)
  await assert.rejects(startTeamService({ ...options, runtimeHome, profileDirectory: join(options.dshHome, 'profile'), installationAnchor: join(options.dshHome, 'missing-sdk/package.json') }), /already exists/)
  assert.equal(existsSync(runtimeHome), false)
})

test('retrying startup reconnects to the existing identity without duplicating or overwriting its snapshot', async t => {
  const base = fixture(t)
  const options = { ...base, runtimeHome: join(base.backupDirectory, '..', 'runtime'), profileDirectory: join(base.dshHome, 'profile'), installationAnchor: join(base.dshHome, 'sdk/package.json') }
  mkdirSync(options.backupDirectory)
  writeFileSync(join(options.backupDirectory, 'kept'), 'first snapshot')
  const runtime = await serveTeamRuntime({ home: options.runtimeHome, identity: serviceDescriptor(options).identity,
    openHost: async () => ({ status: () => ({}), connection: () => ({}), close: async () => {} }),
  })
  let client
  try {
    client = await startTeamService(options)
    assert.equal(client.hello.pid, process.pid)
    assert.equal(readFileSync(join(options.backupDirectory, 'kept'), 'utf8'), 'first snapshot')
    await assert.rejects(startTeamService({ ...options, teamHome: options.teamHome + '-other' }), /identity/)
  } finally { client?.disconnect(); await runtime.close() }
})

test('tampered, incomplete and future snapshot manifests cannot verify', async t => {
  const options = fixture(t)
  await backupTeamService(options)
  const manifestPath = join(options.backupDirectory, 'manifest.json'), original = readFileSync(manifestPath, 'utf8')
  const future = JSON.parse(original)
  future.version = 3
  writeFileSync(manifestPath, JSON.stringify(future))
  await assert.rejects(verifyTeamBackup(options.backupDirectory), /Unsupported/)
  const traversal = JSON.parse(original)
  traversal.files[0].path = '../outside'
  writeFileSync(manifestPath, JSON.stringify(traversal))
  await assert.rejects(verifyTeamBackup(options.backupDirectory), /Invalid/)
  writeFileSync(manifestPath, original)
  writeFileSync(join(options.backupDirectory, 'team/state.json'), 'corrupt')
  await assert.rejects(verifyTeamBackup(options.backupDirectory), /match/)
})

test('symlinks do not silently expand snapshot scope; failure leaves sources unchanged', async t => {
  const options = fixture(t), outside = join(options.backupDirectory, '..', 'outside')
  mkdirSync(outside)
  writeFileSync(join(outside, 'untouched'), 'original')
  symlinkSync(outside, join(options.teamHome, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')
  const state = readFileSync(join(options.teamHome, 'state.json'))
  await assert.rejects(backupTeamService(options), /symbolic link/)
  assert.equal(existsSync(options.backupDirectory), false)
  assert.equal(existsSync(join(options.teamHome, 'state.lock')), false)
  assert.deepEqual(readFileSync(join(options.teamHome, 'state.json')), state)
  assert.equal(readFileSync(join(outside, 'untouched'), 'utf8'), 'original')
})

const restoreTeamBackup = options => service.restoreTeamBackup(options)
const restoreOptions = options => ({ backupDirectory: options.backupDirectory, restoreDirectory: join(options.backupDirectory, '..', 'restored') })
const treeBytes = directory => readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap(entry => {
  const path = join(directory, entry.name)
  return entry.isDirectory() ? [[entry.name + '/', treeBytes(path)]] : [[entry.name, readFileSync(path).toString('base64')]]
})

test('offline restore preserves Native bytes, unknown fields and the source without launching any Host', async t => {
  const options = fixture(t)
  const inflight = '{"turns":{"old":{"botId":"fixture"}},"queued":{},"unknown":true}\n'
  writeFileSync(join(options.teamHome, 'inflight.json'), inflight)
  writeFileSync(join(options.teamHome, 'secrets.json'), '{"secrets":[{"name":"FAKE","value":"fixture-only"}]}')
  mkdirSync(join(options.dshHome, 'attachments'))
  writeFileSync(join(options.dshHome, 'attachments', 'native-image'), Buffer.from([0, 255, 127, 1]))
  await backupTeamService(options)
  const marker = join(options.backupDirectory, 'manifest.json'), manifest = JSON.parse(readFileSync(marker, 'utf8'))
  manifest.future = { preserve: ['unknown', 7] }
  manifest.source = { teamHome: options.teamHome, dshHome: options.dshHome }
  manifest.retainedRuntime = join(options.teamHome, 'runtime')
  writeFileSync(marker, JSON.stringify(manifest, null, 4) + '\n')
  const before = treeBytes(options.backupDirectory), originals = { spawn: childProcess.spawn, fork: childProcess.fork }
  try {
    childProcess.spawn = childProcess.fork = () => { assert.fail('Offline restore must not launch a Host or worker') }
    syncBuiltinESMExports()
    const input = restoreOptions(options), result = await restoreTeamBackup(input)
    assert.deepEqual(result, { ...await verifyTeamBackup(input.restoreDirectory), teamHome: join(input.restoreDirectory, 'team'), dshHome: input.restoreDirectory })
    assert.equal(result.version, 2)
    assert.deepEqual(treeBytes(input.restoreDirectory), before)
    assert.deepEqual(treeBytes(options.backupDirectory), before)
    assert.equal(readFileSync(join(result.teamHome, 'inflight.json'), 'utf8'), inflight)
    for (const name of ['runtime', 'state.lock']) assert.equal(existsSync(join(result.teamHome, name)), false)
    for (const name of ['profiles', 'credentials']) assert.equal(existsSync(join(result.dshHome, name)), false)
    assert.equal(existsSync(manifest.retainedRuntime), false)
    if (process.platform !== 'win32') assert.equal(statSync(result.directory).mode & 0o777, 0o700)
  } finally {
    Object.assign(childProcess, originals)
    syncBuiltinESMExports()
  }
})

test('version one restores only its recorded files and cannot claim version two attachments', async t => {
  const options = fixture(t)
  await backupTeamService(options)
  const marker = join(options.backupDirectory, 'manifest.json'), manifest = JSON.parse(readFileSync(marker, 'utf8'))
  manifest.version = 1
  manifest.future = 'preserve legacy bytes'
  writeFileSync(marker, JSON.stringify(manifest) + '\n')
  const before = treeBytes(options.backupDirectory), input = restoreOptions(options)
  const result = await restoreTeamBackup(input)
  assert.equal(result.version, 1)
  assert.equal(existsSync(join(result.dshHome, 'attachments')), false)
  assert.deepEqual(treeBytes(result.directory), before)
  const attachment = Buffer.from('not part of v1')
  mkdirSync(join(options.backupDirectory, 'attachments'))
  writeFileSync(join(options.backupDirectory, 'attachments', 'object'), attachment)
  manifest.directories.push('attachments')
  manifest.directories.sort()
  manifest.files.push({ path: 'attachments/object', bytes: attachment.length, sha256: createHash('sha256').update(attachment).digest('hex') })
  manifest.files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  writeFileSync(marker, JSON.stringify(manifest))
  await assert.rejects(restoreTeamBackup({ ...input, restoreDirectory: input.restoreDirectory + '-invalid' }), /Invalid/)
  assert.equal(existsSync(input.restoreDirectory + '-invalid'), false)
})

test('restore refuses existing destinations, both overlap directions and parent junction aliases', async t => {
  const options = fixture(t)
  await backupTeamService(options)
  const input = restoreOptions(options)
  mkdirSync(input.restoreDirectory)
  writeFileSync(join(input.restoreDirectory, 'mine'), 'keep')
  await assert.rejects(restoreTeamBackup(input), /already exists/)
  assert.equal(readFileSync(join(input.restoreDirectory, 'mine'), 'utf8'), 'keep')
  for (const restoreDirectory of [options.backupDirectory, join(options.backupDirectory, 'inside'), join(options.backupDirectory, '..')]) {
    await assert.rejects(restoreTeamBackup({ ...input, restoreDirectory }), /overlap/)
  }
  const alias = join(options.backupDirectory, '..', 'alias')
  symlinkSync(options.backupDirectory, alias, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(restoreTeamBackup({ ...input, restoreDirectory: join(alias, 'inside') }), /overlap/)
  assert.equal(existsSync(join(options.backupDirectory, 'inside')), false)
  await assert.rejects(restoreTeamBackup({ ...input, restoreDirectory: 'relative' }), /absolute/)
  assert.deepEqual(readdirSync(join(options.backupDirectory, '..')).filter(name => name.startsWith('.chatchat-restore-')), [])
})

test('restore refuses self-consistent snapshots carrying Runtime ownership or lacking team state', async t => {
  for (const path of ['runtime', 'state.lock', 'state.lock.lease', 'state.lock.tmp-owner', 'state.lock.lease.tmp-owner']) {
    const options = fixture(t)
    await backupTeamService(options)
    const marker = join(options.backupDirectory, 'manifest.json'), manifest = JSON.parse(readFileSync(marker, 'utf8'))
    const bytes = Buffer.from('fixture-owned-process-or-lock')
    const directory = path === 'runtime' || path === 'state.lock.lease'
    if (directory) {
      mkdirSync(join(options.backupDirectory, 'team', path))
      manifest.directories.push('team/' + path)
      manifest.directories.sort()
    }
    const file = 'team/' + path + (directory ? '/owner.json' : '')
    writeFileSync(join(options.backupDirectory, file), bytes)
    manifest.files.push({ path: file, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })
    manifest.files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
    writeFileSync(marker, JSON.stringify(manifest))
    await verifyTeamBackup(options.backupDirectory)
    await assert.rejects(restoreTeamBackup(restoreOptions(options)), /Runtime|lock/)
    assert.equal(existsSync(restoreOptions(options).restoreDirectory), false)
  }
  const options = fixture(t)
  await backupTeamService(options)
  const marker = join(options.backupDirectory, 'manifest.json'), manifest = JSON.parse(readFileSync(marker, 'utf8'))
  rmSync(join(options.backupDirectory, 'team/state.json'))
  manifest.files = manifest.files.filter(file => file.path !== 'team/state.json')
  writeFileSync(marker, JSON.stringify(manifest))
  await verifyTeamBackup(options.backupDirectory)
  await assert.rejects(restoreTeamBackup(restoreOptions(options)), /state.json/)
  assert.equal(existsSync(restoreOptions(options).restoreDirectory), false)
})

test('restore rejects internal links, corrupted and unknown-version snapshots without publishing', async t => {
  const options = fixture(t)
  await backupTeamService(options)
  const input = restoreOptions(options), marker = join(options.backupDirectory, 'manifest.json'), original = readFileSync(marker)
  symlinkSync(options.teamHome, join(options.backupDirectory, 'team', 'alias'), process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(restoreTeamBackup(input), /symbolic link/)
  rmSync(join(options.backupDirectory, 'team', 'alias'))
  const future = JSON.parse(original)
  future.version = 99
  writeFileSync(marker, JSON.stringify(future))
  await assert.rejects(restoreTeamBackup(input), /Unsupported/)
  writeFileSync(marker, original)
  writeFileSync(join(options.backupDirectory, 'team/state.json'), 'changed')
  await assert.rejects(restoreTeamBackup(input), /match/)
  assert.equal(existsSync(input.restoreDirectory), false)
})

test('restore validates a linked snapshot before reading its manifest', async t => {
  const options = fixture(t)
  await backupTeamService(options)
  const alias = join(options.backupDirectory, '..', 'linked-backup')
  symlinkSync(options.backupDirectory, alias, process.platform === 'win32' ? 'junction' : 'dir')
  const marker = join(alias, 'manifest.json')
  const original = fs.readFile
  try {
    fs.readFile = async (path, ...args) => {
      assert.notEqual(path, marker, 'Linked manifest must be rejected before reading it')
      return original(path, ...args)
    }
    syncBuiltinESMExports()
    await assert.rejects(restoreTeamBackup({ ...restoreOptions(options), backupDirectory: alias }), /Invalid snapshot manifest/)
  } finally { fs.readFile = original; syncBuiltinESMExports() }
  assert.equal(existsSync(restoreOptions(options).restoreDirectory), false)
})

test('restore copy failure or source changes remove staging and never publish', async t => {
  const options = fixture(t)
  await backupTeamService(options)
  const input = restoreOptions(options), original = fs.cp
  const marker = join(options.backupDirectory, 'manifest.json'), manifest = readFileSync(marker)
  const state = readFileSync(join(options.backupDirectory, 'team/state.json'))
  try {
    fs.cp = async (...args) => { await original(...args); throw new Error('restore copy fixture failure') }
    syncBuiltinESMExports()
    await assert.rejects(restoreTeamBackup(input), /restore copy fixture failure/)
    fs.cp = async (...args) => {
      await original(...args)
      writeFileSync(join(options.backupDirectory, 'team/state.json'), 'source changed during restore')
    }
    syncBuiltinESMExports()
    await assert.rejects(restoreTeamBackup(input), /match|changed/)
    assert.equal(readFileSync(join(options.backupDirectory, 'team/state.json'), 'utf8'), 'source changed during restore')
    writeFileSync(join(options.backupDirectory, 'team/state.json'), state)
    fs.cp = async (...args) => {
      await original(...args)
      writeFileSync(marker, JSON.stringify({ ...JSON.parse(manifest), concurrent: true }))
    }
    syncBuiltinESMExports()
    await assert.rejects(restoreTeamBackup(input), /changed/)
    assert.equal(existsSync(input.restoreDirectory), false)
    assert.deepEqual(readdirSync(join(options.backupDirectory, '..')).filter(name => name.startsWith('.chatchat-restore-')), [])
  } finally { fs.cp = original; syncBuiltinESMExports() }
})

test('a destination created during restore is preserved rather than replaced', async t => {
  const options = fixture(t)
  await backupTeamService(options)
  const input = restoreOptions(options), original = fs.cp
  try {
    fs.cp = async (...args) => {
      await original(...args)
      mkdirSync(input.restoreDirectory, { recursive: true })
      writeFileSync(join(input.restoreDirectory, 'mine'), 'concurrent owner')
    }
    syncBuiltinESMExports()
    await assert.rejects(restoreTeamBackup(input), /already exists/)
    assert.equal(readFileSync(join(input.restoreDirectory, 'mine'), 'utf8'), 'concurrent owner')
    assert.deepEqual(readdirSync(join(options.backupDirectory, '..')).filter(name => name.startsWith('.chatchat-restore-')), [])
  } finally { fs.cp = original; syncBuiltinESMExports() }
})
