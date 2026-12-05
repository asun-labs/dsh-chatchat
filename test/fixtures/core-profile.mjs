import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { installPrompt, installPermissions, installFolders, installPrivacy } from './core.mjs'

const base = join(process.cwd(), 'profile-fixture')
const home = join(base, 'data'), teamFolder = join(home, 'workspace')
const project = join(base, 'project'), privateFolder = join(base, 'private')
for (const path of [teamFolder, project, privateFolder]) mkdirSync(path, { recursive: true })
const bots = {
  main: { id: 'main', name: 'Main', sessionId: 'main' },
  worker: { id: 'worker', name: '111', role: 'Translator', instructions: 'Translate technical reports.', sessionId: 'worker', segments: [{ sessionId: 'worker-old' }], workDir: project, permission: 'workspace-write' },
  private: { id: 'private', name: 'Private', sessionId: 'private', private: true, workDir: privateFolder },
}
const room = { id: 'room', name: 'Project', members: ['main', 'worker'], sessions: { worker: 'group-worker' }, permission: 'danger-full-access' }
const workspaces = new Map([
  ['internal', { id: 'internal', path: teamFolder }],
  ['ordinary', { id: 'ordinary', path: project }],
  ['alias', { id: 'alias', path: join(teamFolder, '..', 'workspace') }],
])
const sessions = new Map(['main', 'worker', 'group-worker', 'private'].map(id => [id, { id, session: { id, header: { cwd: project } } }]))
sessions.set('private-child', { id: 'private-child', session: { id: 'private-child', header: { parentSession: 'private' } } })
const cleanups = [], writes = [], approvals = []
let ownership, section, execute, approvalResult = 'rejected', approvalAvailable = true
const rt = {
  home, dshHome: join(base, 'host'), statePath: join(home, 'state.json'), config: {}, branding: { botName: 'Main' },
  state: { bots, rooms: { room }, workspaceId: 'internal', privateArchives: [] },
  groupOwners: new Map([['group-worker', { botId: 'worker', roomId: 'room' }]]),
  botOf: id => bots[id], findBot: name => Object.values(bots).find(bot => bot.name === name || bot.id === name),
  selfOf: id => id === 'group-worker' || id === 'worker-old' ? 'worker' : bots[id]?.id,
  roomOf: id => id === 'room' ? room : undefined, isMain: id => id === 'main',
  chatOf: id => id, groupSessionsOf: id => id === 'worker' ? ['group-worker'] : [],
  resolveAgent: async id => sessions.get(id), load: async () => {}, save: async () => {}, onSaved: () => () => {}, warn() {},
}
const approval = () => approvalAvailable ? { request: async request => { approvals.push(request); return approvalResult } } : undefined
const dataRoots = () => [rt.home, rt.dshHome]
installFolders(rt, {
  workspacePath: id => workspaces.get(id)?.path, defaultTeamFolder: () => teamFolder, dataRoots,
  workingDirectory: session => session.header.cwd,
  resolveWorkspace: async path => [...workspaces.values()].find(workspace => workspace.path === path),
  createWorkspace: async () => { throw new Error('existing workspaces must be reused') },
  listWorkspaces: () => [...workspaces.values()], sandboxPolicy: () => undefined,
  approval, directoryPicker: () => undefined,
})
installPrivacy(rt, { dataRoots, approval, onToolExecute: listener => { execute = listener } })
installPrompt(rt, {
  getWorkspace: id => workspaces.get(id), provideOwnership: value => { ownership = value },
  effect: setup => cleanups.push(setup()), registerPromptSection: value => { section = value },
})
try {
  const prompt = id => section.text({ scope: { session: { id } } })
  assert.match(prompt('worker'), /You are 111.*Translator/)
  assert.match(prompt('worker'), /Translate technical reports/)
  assert(!prompt('worker').includes('## You are the Main Bot'))
  assert(prompt('main').includes('## You are the Main Bot'))
  assert.equal(prompt('group-worker'), prompt('worker'))
  const before = prompt('worker')
  bots.main.name = 'Renamed Main'
  assert.equal(prompt('worker'), before, 'another Bot changing must not change the worker identity prefix')
  bots.worker.instructions = 'Use short translations.'
  assert.match(prompt('worker'), /Use short translations/)
  assert.match(prompt('room'), /only the relay, not a participant/)
  assert.equal(prompt('outside'), '')
  assert(ownership.getSessionIds().includes('worker-old'))
  assert(ownership.getSessionIds().includes('group-worker'))
  assert(ownership.owns('worker-old'))
  assert(ownership.ownsWorkspace('internal'))
  assert(ownership.ownsWorkspace('alias'))
  assert(!ownership.ownsWorkspace('ordinary'), 'working in a user project must not make that workspace private')

  const presets = {
    catalog: () => ({ options: ['workspace-write', 'danger-full-access', 'auto'].map(value => ({ value })), defaultPreset: 'workspace-write' }),
    resolve: name => { if (!['workspace-write', 'danger-full-access', 'auto'].includes(name)) throw new Error('unknown preset') },
    set: (session, name) => writes.push([session.id, name]),
  }
  installPermissions(rt, { permissionPresets: () => presets })
  assert.deepEqual(rt.permissionCatalog().options.map(option => option.value), ['workspace-write', 'danger-full-access'])
  await assert.rejects(rt.setPermission(bots.worker, 'auto'), /one Session only/)
  await rt.applyPermission(bots.worker, 'worker')
  await rt.applyPermission(bots.worker, 'group-worker')
  assert.deepEqual(writes, [['worker', 'workspace-write'], ['group-worker', 'danger-full-access']])
  const resolveAgent = rt.resolveAgent, releases = []
  rt.resolveAgent = id => id === 'worker' ? new Promise(resolve => releases.push(() => resolve(sessions.get(id)))) : resolveAgent(id)
  writes.length = 0
  const old = rt.setPermission(bots.worker, 'workspace-write')
  const latest = rt.setPermission(bots.worker, 'danger-full-access')
  releases[1]()
  await latest
  releases[0]()
  await old
  assert.deepEqual(writes, [['worker', 'danger-full-access']])
  assert.equal(bots.worker.permission, 'danger-full-access')
  rt.resolveAgent = resolveAgent
  await rt.setRoomPermission(room, null)
  assert.equal(room.permission, undefined)
  assert.deepEqual(writes.at(-1), ['group-worker', 'danger-full-access'])

  assert.equal(await rt.cleanWorkDir(project), resolve(project))
  await assert.rejects(rt.cleanWorkDir(home), /holds DeepSeek Harness data/)
  assert.equal(await rt.cleanWorkDir(teamFolder), undefined)
  const exec = (name, args, id = 'worker') => ({ name, arguments: args, agent: sessions.get(id), callId: 'call' })
  let allowed = 0
  const next = () => { allowed += 1; return 'executed' }
  const privateMemory = join(home, 'memory', 'bots', 'private', 'MEMORY.md')
  await assert.rejects(execute(exec('read', { file_path: privateMemory }), next), /private Bot/)
  assert.equal(allowed, 0)
  assert.equal(await execute(exec('read', { file_path: privateMemory }, 'private'), next), 'executed')
  await assert.rejects(execute(exec('session_event_read', { session_id: 'private-child' }), next), /private Bot/)
  await assert.rejects(execute(exec('message_bot', { to: '111', message: 'Private fact' }, 'private'), next), /did not allow/)
  assert.equal(approvals.length, 1)
  assert.match(approvals[0].reason, /Private fact/)
  approvalResult = 'allowed-once'
  assert.equal(await execute(exec('message_bot', { to: '111', message: 'Shared fact' }, 'private'), next), 'executed')
  approvalAvailable = false
  await assert.rejects(execute(exec('message_bot', { to: '111', message: 'Keep closed' }, 'private-child'), next), /no way to ask/)
  rt.state.privateArchives.push({ id: 'private', name: 'Private', workDir: privateFolder, sessionIds: ['private'] })
  delete bots.private
  await assert.rejects(execute(exec('read', { file_path: privateMemory }), next), /private Bot/)
} finally {
  for (const cleanup of cleanups.reverse()) await cleanup?.()
}
