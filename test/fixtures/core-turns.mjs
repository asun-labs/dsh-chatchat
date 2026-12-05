import assert from 'node:assert/strict'
import { installTurns } from './core.mjs'

const starts = [], ends = [], opened = [], settled = [], interrupted = [], cancelled = [], removed = []
const child = { id: 'child', status: 'running', session: { id: 'child', header: { origin: 'subagent', parentSession: 'worker' } }, cancel: cause => cancelled.push(cause) }
const parent = { id: 'worker', status: 'running', session: { id: 'worker', header: {} }, inbox: {
  nextStep: [{ id: 'settled', source: { kind: 'subagent-settled', senderSessionId: 'child' } }, { id: 'user', source: { kind: 'user' } }],
  nextTurn: [], remove: id => removed.push(id),
} }
const fork = { id: 'fork', status: 'running', session: { id: 'fork', header: { origin: 'fork', parentSession: 'worker' } } }
const agents = new Map([parent, child, fork].map(agent => [agent.id, agent]))
let sessionEvent, toolResult, location
const rt = {
  state: {}, groupOwners: new Map([['group-worker', { roomId: 'room' }]]), chatOwners: new Map([['worker', 'worker']]),
  botOf: id => id === 'worker' ? { id, name: 'Worker' } : undefined,
  selfOf: id => id, roomOf: id => id === 'room' ? { id, name: 'Project' } : undefined,
  isBotSession: id => id === 'worker', load: async () => {},
  resolveAgent: async id => agents.get(id),
  workOf: info => info?.exchangeId === 'request' ? 'work' : undefined,
  ownsWork: (owner, work) => owner === 'worker' && work === 'work',
  openWork: (...args) => opened.push(args), settleSubWork: (...args) => settled.push(args),
}
installTurns(rt, {
  absoluteLinks: text => text, reminderText: text => text,
  listAgents: () => [...agents.values()], getAgent: id => agents.get(id),
  interruptSubagent: async (...args) => interrupted.push(args),
  onSubagentStart: listener => starts.push(listener), onSubagentEnd: listener => ends.push(listener),
  onSessionEvent: listener => { sessionEvent = listener }, onToolResult: listener => { toolResult = listener },
  watchPromptRejections: placeOf => { location = placeOf },
})
assert.equal(typeof sessionEvent, 'function')
assert.equal(typeof toolResult, 'function')
assert.equal(location('group-worker'), 'group "Project"')
rt.liveOf('worker').info = { exchangeId: 'request' }
for (const listener of starts) listener({ id: 'child', runId: 'run-one' }, 'worker')
assert(rt.hasSubagents('worker'))
assert.deepEqual(opened, [['run-one', { from: 'worker', parent: 'work', name: 'subagent', child: 'child' }]])
for (const listener of ends) listener({ id: 'child', runId: 'run-one', stopReason: 'completed', lastAssistantMessage: [{ type: 'text', text: 'First result' }] })
assert(!rt.hasSubagents('worker'))
assert.deepEqual(settled[0], ['run-one', 'First result', 'child'])
for (const listener of starts) listener({ id: 'child', runId: 'run-two' }, 'worker')
assert.equal(opened[1][0], 'run-two', 'a continued child has a distinct work run')
for (const listener of ends) listener({ id: 'child', runId: 'run-two', stopReason: 'cancelled', lastAssistantMessage: [{ type: 'text', text: 'Partial result' }] })
assert.match(settled[1][1], /cancelled.*before it finished/)
assert.match(settled[1][1], /Partial result/)

await rt.adoptLiveWork()
assert.equal(rt.live.get('worker').turn, -1)
assert(rt.hasSubagents('worker'), 'hot reload must adopt the live child work')
assert(!rt.live.has('fork'), 'a fork of the user conversation is not a Bot child')
assert.equal(await rt.stopSubagents('worker'), true)
assert.deepEqual(interrupted, [['child', { kind: 'user', parentSessionId: 'worker' }]])
assert.deepEqual(cancelled, [{ kind: 'user' }])
assert.deepEqual(removed, ['settled'])
assert(!rt.hasSubagents('worker'))
for (const listener of starts) listener({ id: 'child', runId: 'late-run' })
assert(!rt.hasSubagents('worker'), 'a late child event must not restore a stopped wait')
rt.liveOf('deleted')
sessionEvent({ id: 'deleted' }, { type: 'turn/end' })
assert(!rt.live.has('deleted'))
