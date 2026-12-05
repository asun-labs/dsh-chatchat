import assert from 'node:assert/strict'
import { mock } from 'node:test'
import { installAgents, installApprovals, installSteer, STEER_CUT } from './core.mjs'

const archived = [], renamed = [], created = []
let failArchive = false, counter = 0
const rt = {
  state: { agents: {} }, branding: { agentName: 'Native Agent' },
  own: (value, key) => Object.hasOwn(value, key) ? value[key] : undefined,
  readOnly: () => undefined, save: async () => rt.indexAgents(), ensureWorkspace: async () => 'team-workspace',
  resolveAgent: async id => ({ session: { id } }), selfOf: id => id === 'worker' ? 'worker' : undefined,
  botOf: () => undefined, roomOf: () => undefined,
}
installAgents(rt, {
  getWorkspace: id => id === 'other-workspace' ? {} : undefined,
  createSession: async request => { created.push(request); return { sessionId: 'plain-' + ++counter } },
  archiveSession: async id => { if (failArchive && id === 'foreign') throw new Error('archive refused'); archived.push(id) },
  renameSession: async (...args) => renamed.push(args),
})
const plain = await rt.addAgent()
assert.equal(rt.agentOf('plain-1'), plain)
assert.equal(rt.agentOf('worker'), undefined)
assert.deepEqual(created[0], { workspaceId: 'team-workspace' })
await rt.createAgentSession(plain.id, 'other-workspace')
assert.deepEqual(created[1], { workspaceId: 'other-workspace' })
await rt.adoptAgentSession(plain.id, 'foreign')
await assert.rejects(rt.adoptAgentSession(plain.id, 'worker'), /already belongs/)
await rt.renameAgentSession(plain.id, 'foreign', '  Project  ')
assert.deepEqual(renamed[0], [{ id: 'foreign' }, 'Project'])
failArchive = true
await assert.rejects(rt.removeAgent(plain.id), /archive refused/)
assert.deepEqual(plain.sessions, ['foreign'], 'failed archive must retain ownership for a retry')
assert.equal(rt.agentOf('foreign'), plain)
failArchive = false
await rt.removeAgent(plain.id)
assert.equal(rt.agentOf('foreign'), undefined)

let approval, priority
const track = {
  groupOwners: new Map([['group-worker', { botId: 'worker', roomId: 'room' }]]), chatOwners: new Map([['worker', 'worker']]),
  warn() {}, yieldRoomTurn: id => { assert.equal(id, 'group-worker') },
}
installApprovals(track, { onRequest: (handler, options) => { approval = handler; priority = options } })
assert.equal(priority.prepend, true)
const ownController = new AbortController()
const request = { agent: { session: { id: 'worker' } }, toolName: 'write', reason: 'Change a file', signal: ownController.signal }
let nativeSignal
const own = approval(request, () => new Promise(resolve => {
  nativeSignal = request.signal
  nativeSignal.addEventListener('abort', () => resolve('cancelled'), { once: true })
}))
const pending = track.approvalsView()[0]
assert.equal(pending.answerable, true)
track.answerApproval(pending.id, 'allow')
assert.equal(await own, 'allowed-once')
assert(nativeSignal.aborted)
assert.equal(request.signal, ownController.signal)
assert.equal(track.approvalsView().length, 0)
await assert.rejects(async () => track.answerApproval(pending.id, 'allow'), error => error.code === 'bot/stale')
let nativeGroup = 0
const group = approval({ agent: { session: { id: 'group-worker' } }, toolName: 'write' }, () => { nativeGroup++; return 'allowed-once' })
assert.equal(nativeGroup, 0)
track.cancelApprovals('group-worker')
assert.equal(await group, 'cancelled')
const nativeError = new Error('native answerer refused')
await assert.rejects(approval({ agent: { session: { id: 'worker' } } }, () => Promise.reject(nativeError)), error => error === nativeError)
assert.equal(track.approvalsView().length, 0)

const nextStep = [{ id: 'steer', source: { kind: 'user' } }], nextTurn = [{ id: 'queued' }]
const cancelled = [], cut = [], notices = [], cleanups = []
const agent = { id: 'worker', session: { id: 'worker' }, status: 'running',
  inbox: { nextStep, nextTurn,
    remove(id) { for (const list of [nextStep, nextTurn]) { const at = list.findIndex(message => message.id === id); if (at !== -1) list.splice(at, 1) } },
    prepend(_kind, message) { nextTurn.unshift(message) },
  },
  cancel: (...args) => cancelled.push(args), send: message => nextTurn.push(message),
  followup: message => notices.push(message), inject: message => notices.push(message),
}
let event, shadow
const native = Promise.withResolvers()
const definition = {
  output: { schema: { oneOf: [{ properties: { kind: { const: 'promoted' }, cwd: {}, jobId: {}, timeoutMs: {}, output: {} } }] },
    render: (_args, value) => [{ text: value.output }] },
  execute: () => native.promise,
}
const steer = { ...track, live: new Map([['worker', { turn: 1, calls: new Map() }]]),
  isBotSession: id => id === 'worker', readOnly: () => undefined, markSteerCut: id => cut.push(id), sessionFolder: () => process.cwd() }
installSteer(steer, {
  boundContextSummary: text => text, createUserMessage: value => value, getAgent: id => id === 'worker' ? agent : undefined,
  getTool: name => name === 'bash' ? definition : undefined,
  agentTools: () => ({ register: def => { shadow = def; return () => { shadow = undefined } } }),
  onSessionEvent: listener => { event = listener },
  attachJobs: attach => attach({ jobs: { read: () => ({ job: { status: 'running' }, chunks: [{ text: 'partial output' }] }) }, effect: setup => cleanups.push(setup()) }),
})
event({ id: 'worker' }, { type: 'step/start' })
await new Promise(resolve => setImmediate(resolve))
assert.deepEqual(cut, ['worker'])
assert.deepEqual(cancelled, [[{ kind: 'hook', reason: STEER_CUT }, { keepInbox: true }]])
assert.equal(nextTurn[0].id, 'steer')
event({ id: 'worker' }, { type: 'step/end' })
nextStep.push({ id: 'during-shell', source: { kind: 'user' } })
event({ id: 'worker' }, { type: 'job/registered', data: { jobId: 'job', toolCall: { callId: 'shell' } } })
const lifts = steer.shadowShells(agent)
mock.timers.enable({ apis: ['setTimeout'] })
try {
  const running = shadow.execute({ command: 'long task' }, { agent, callId: 'shell' })
  await new Promise(resolve => setImmediate(resolve))
  mock.timers.tick(1001)
  const detached = await running
  assert.equal(detached.kind, 'promoted')
  assert.equal(detached.jobId, 'job')
  assert.equal(detached.output, 'partial output')
  agent.status = 'idle'
  native.resolve({ kind: 'completed', output: 'all finished' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(notices.length, 1)
  assert.match(notices[0].content[0].text, /all finished/)
} finally {
  mock.timers.reset()
  for (const lift of lifts ?? []) lift()
  for (const cleanup of cleanups.reverse()) cleanup?.()
}
