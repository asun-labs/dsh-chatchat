import assert from 'node:assert/strict'
import { mock } from 'node:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { AcpEngine, createLocalAgentAdapter, installStore, installGroups, installRoster, installResume, installGoals, RESUME_DELAY_MS, SOURCE_KIND, textOf, validateCustom, isLocalAgentRoute } from './core.mjs'
import './core-memory.mjs'
import './core-delivery.mjs'
import './core-turns.mjs'
import './core-profile.mjs'
import './core-models.mjs'
import './core-conversation.mjs'
import './core-control.mjs'
assert.equal(textOf([{ type: 'text', text: 'hello' }, { type: 'image' }]), 'hello')
assert(isLocalAgentRoute('local-codex-cli'))
assert.throws(() => validateCustom({ name: 'bad', command: 'node', args: ['a\nb'] }))
const engine = new AcpEngine('local-fixture', { name: 'Fixture', command: process.execPath, args: ['fake-acp.mjs'] }, { findExecutable: value => value })
const records = {}
class AgentError extends Error { constructor(message, code) { super(message); this.code = code } }
const Adapter = createLocalAgentAdapter(class {}, AgentError)
const adapter = new Adapter({
  customAgents: () => [{ id: 'fixture', name: 'Fixture', command: process.execPath }],
  findExecutable: value => value, spawnEngine: () => engine,
  record: id => records[id], saveRecord: (id, value) => { records[id] = value },
  presetFor: () => 'workspace-write', cwdFor: async () => process.cwd(),
  probeCwd: () => process.cwd(), toolsFor: () => [],
})
try {
  for (const id of ['bot-1', 'bot-2']) {
    let answer = ''
    for await (const event of adapter.stream({ provider: 'local-acp-fixture', model: 'default', sessionId: id,
      messages: [{ id: 'm1', role: 'user', content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } }],
      tools: [], signal: AbortSignal.timeout(5000),
    })) if (event.type === 'text-delta') answer += event.text
    assert(answer.includes('ok'))
  }
  assert(records['bot-1'].cliSessionId)
  assert.notEqual(records['bot-1'].cliSessionId, records['bot-2'].cliSessionId)
} finally { await adapter.dispose() }
const openStore = () => {
  const cleanups = []
  const runtime = { home: process.cwd(), statePath: process.cwd() + '/state.json', warn() {} }
  installStore(runtime, { effect: setup => cleanups.push(setup()), sessions: { archivedSessionIds: [] } })
  return { runtime, close: () => Promise.all(cleanups.splice(0).map(cleanup => cleanup?.())) }
}
const first = openStore()
await first.runtime.load()
first.runtime.state.prefs.regressionMarker = 'retained'
await first.runtime.save()
await first.close()
const reopened = openStore()
try {
  await reopened.runtime.load()
  assert.equal(reopened.runtime.state.version, 1)
  assert.equal(reopened.runtime.state.prefs.regressionMarker, 'retained')
} finally { await reopened.close() }
const bots = [{ id: 'alpha', name: 'Alpha' }, { id: 'beta', name: 'Beta' }]
const room = { id: 'room', name: 'Fixture group', members: bots.map(bot => bot.id), admin: 'alpha', mode: 'all',
  log: [], seq: 0, seen: {}, sessions: { alpha: 'room-alpha', beta: 'room-beta' } }
const deliveries = [], followed = [], flushed = [], cleanups = []
let stream
const group = {
  home: process.cwd(), teamTools: [], roomProgress: new Map(), roomWaiters: new Map(),
  roomInbox: new Map([['room', [{ text: 'Please report in order' }]]]),
  groupOwners: new Map(), chatOwners: new Map(), live: new Map(),
  roomOf: id => id === room.id ? room : undefined,
  botOf: id => bots.find(bot => bot.id === id), isAdminOf: (room, id) => room.admin === id,
  findBot: name => bots.find(bot => bot.id === name || bot.name === name),
  selfOf: id => id.replace('room-', ''), isMain: id => id === 'alpha',
  load: async () => {}, save: async () => {}, ensureCapabilities: async () => {},
  sessionOfRoom: room => room.id, ownRequest: () => false,
  resolveAgent: async id => ({ session: { id }, followup: message => followed.push(message) }),
  deliver: async request => {
    deliveries.push(request)
    group.roomWaiters.get(request.exchangeId).resolve(group.botOf(request.toId).name + ': completed')
  },
  warn: (...args) => { throw new Error(args.join(' ')) },
}
installGroups(group, {
  createUserMessage: message => message, defineTool: tool => tool,
  GROUP_REF: { type: 'string' }, output: {}, failureLine: failure => failure.code,
  archiveSession: async () => { throw new Error('existing member sessions must be reused') },
  flushSession: async session => flushed.push(session.id),
  effect: setup => cleanups.push(setup()), onStream: listener => { stream = listener },
})
installGoals(group, {
  createUserMessage: message => message, defineTool: tool => tool, output: {},
  flushSession: async session => flushed.push(session.id),
})
try {
  await group.greetRoom('room')
  assert.deepEqual(flushed, ['room'])
  assert.equal(followed[0].source.role, 'kickoff')
  const round = JSON.parse(await group.teamTools.find(tool => tool.name === 'group_relay').execute({}, {
    agent: { id: 'room' }, callId: 'round', signal: AbortSignal.timeout(5000),
  }))
  assert.deepEqual(deliveries.map(request => [request.toId, request.sessionId]), [['alpha', 'room-alpha'], ['beta', 'room-beta']])
  assert.deepEqual(round.replies.map(reply => [reply.name, reply.text]), [['Alpha', 'completed'], ['Beta', 'completed']])
  assert(deliveries[1].text.includes('Alpha: completed'), 'the next member must see the earlier reply')
  assert.equal(group.roomProgress.size, 0)
  assert.equal(group.roomWaiters.size, 0)
  const events = await Array.fromAsync(stream({ sessionId: 'room', tools: [{ name: 'group_relay' }],
    messages: [{ role: 'user', source: { kind: 'user' } }],
  }, () => { throw new Error('group relay must not call a model') }))
  assert.equal(events.find(event => event.type === 'tool-call-delta').name, 'group_relay')
  await group.goalDraft('room', 'Deliver a checked result')
  assert.equal(followed.at(-1).source.goal, 'draft')
  assert.equal(room.goal.status, 'drafting')
  group.groupOwners.set('room-alpha', { botId: 'alpha', roomId: 'room' })
  group.groupOwners.set('room-beta', { botId: 'beta', roomId: 'room' })
  const goal = group.teamTools.find(tool => tool.name === 'group_goal')
  const executeGoal = (actor, args) => goal.execute(args, { agent: { id: 'room-' + actor } })
  await executeGoal('alpha', { action: 'start', objective: 'Deliver the fixture', acceptance: 'Both results checked',
    stages: [{ title: 'Check', acceptance: 'Fixtures pass', tasks: [{ bot: 'Alpha', task: 'Build' }, { bot: 'Beta', task: 'Review' }] }],
  })
  assert.equal(room.goal.status, 'active')
  assert.match(await executeGoal('beta', { action: 'pass', evidence: 'unchecked' }), /Only Alpha/)
  assert.match(await executeGoal('alpha', { action: 'complete', evidence: 'unchecked', summary: 'done' }), /has not passed/)
  assert.equal(room.goal.current, 0)
  await executeGoal('alpha', { action: 'pass', evidence: 'Fixtures passed' })
  await executeGoal('alpha', { action: 'complete', evidence: 'Both results checked', summary: 'Delivered' })
  assert.equal(room.goal.status, 'complete')
} finally { for (const cleanup of cleanups) await cleanup?.() }

const team = openStore()
try {
  const rt = team.runtime
  await rt.load()
  const calls = [], archived = []
  let nextSession = 0
  Object.assign(rt, {
    config: { integrated: true }, defaults: { mainName: 'Main', mainRole: 'Leader' },
    branding: { botName: 'Main', image: 'data:image/png;base64,YQ==' },
    roomProgress: new Map(), roomInbox: new Map(),
    defaultTeamFolder: () => process.cwd(), teamFolder: () => process.cwd(),
    resolveAgent: async id => ({ session: { id } }),
    defaultBotModel: async () => undefined, desiredModel: async () => undefined,
    restorePinnedModels: async () => {}, privateClash: async () => undefined,
    checkNoPrivate: () => {}, archiveBotMemory: async () => undefined,
    releaseBot: async () => {}, forgetBotSecrets: async () => {},
  })
  installRoster(rt, {
    hasWorkspace: id => id === 'workspace', resolveWorkspace: async () => undefined,
    createWorkspace: async () => ({ id: 'workspace' }),
    createSession: async options => {
      calls.push(['create', options])
      return { sessionId: 'session-' + ++nextSession }
    },
    renameSession: async (session, name) => calls.push(['rename', session.id, name]),
    archiveSession: async id => archived.push(id),
    sessionPreset: async () => ({ agentPreset: 'fixture' }),
    initializeWorkspace: async () => calls.push(['initialize']),
    migrateBrandNames: async () => {},
  })
  await rt.bootstrap()
  const main = rt.botOf(rt.state.mainBotIds[0])
  assert(main)
  assert.equal(calls[0][0], 'initialize')
  assert.equal(calls.find(call => call[0] === 'create')[1].agentPreset, 'fixture')
  const worker = await rt.createBot({ name: 'Worker', instructions: 'Use your own role', avatar: { shape: 'star' } })
  assert.equal(worker.kickoff.main, undefined)
  assert(!worker.kickoff.text.includes('Main Bot'))
  const created = nextSession
  await assert.rejects(rt.createBot({ name: 'Worker' }), /already exists/)
  await assert.rejects(rt.createBot({ name: 'Invalid', avatar: { image: 'https:\/\/fixture.invalid/a.png' } }), /Avatar images/)
  assert.equal(nextSession, created, 'invalid creates must not make native sessions')
  await rt.setFlags(worker.id, { hidden: true })
  const room = await rt.createRoom({ members: [main.id, worker.id], admin: worker.id })
  assert(room.members.includes(worker.id), 'hidden means retained, not deleted')
  await rt.deleteBot(worker.id)
  assert.equal(rt.botOf(worker.id), undefined)
  assert.deepEqual(room.members, [main.id])
  assert.equal(room.admin, null)
  assert(archived.includes(worker.id))
  await team.close()
  const restored = openStore()
  try {
    installRoster(restored.runtime, {})
    await restored.runtime.load()
    assert.equal(restored.runtime.botOf(worker.id), undefined)
    assert.deepEqual(restored.runtime.roomOf(room.id).members, [main.id])
  } finally { await restored.close() }

  const inbox = { nextStep: [], nextTurn: [{ source: { exchangeId: 'inbox' } }] }
  writeFileSync('inflight.json', JSON.stringify({ turns: {}, queued: {
    [main.id]: ['inbox', 'taken'].map(exchangeId => ({ at: 1, args: { toId: main.id, exchangeId, text: 'same request' } })),
  } }))
  const effects = [], sends = []
  let sessionEvent, discard, inspected
  const inspection = new Promise(resolve => { inspected = resolve })
  const recovery = {
    home: process.cwd(), load: async () => {}, readOnly: () => undefined,
    chatOf: id => id, botOf: id => id === main.id ? main : undefined,
    isBotSession: id => id === main.id, roomOf: () => undefined,
    chatOwners: new Map([[main.id, main.id]]), groupOwners: new Map(), live: new Map(),
    resolveAgent: async () => { inspected(); return { inbox } },
    deliver: async args => sends.push(args), warn() {},
  }
  mock.timers.enable({ apis: ['setTimeout'] })
  try {
    installResume(recovery, {
      onSessionEvent: listener => { sessionEvent = listener }, onDiscard: listener => { discard = listener },
      effect: setup => effects.push(setup()), inspectSession: undefined,
    })
    sessionEvent({ id: main.id }, { type: 'user/message', data: { source: { kind: SOURCE_KIND, exchangeId: 'taken' } } })
    mock.timers.tick(RESUME_DELAY_MS)
    await inspection
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(sends, [], 'already taken or still queued native messages must not be replayed')
    assert.deepEqual(recovery.unreadOf(main.id).map(args => args.exchangeId), ['inbox'])
    discard({ message: { source: { kind: SOURCE_KIND, exchangeId: 'inbox' } } })
    assert.deepEqual(recovery.unreadOf(main.id), [])
  } finally {
    for (const cleanup of effects) await cleanup?.()
    mock.timers.reset()
  }
  assert.deepEqual(JSON.parse(readFileSync('inflight.json', 'utf8')).queued, {})
} finally { await team.close() }
