import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { installTools, installParts, questionReply, historyEntry, viewCardText, REPLY_KIND } from './core.mjs'

const home = join(process.cwd(), 'conversation-fixture')
mkdirSync(home, { recursive: true })
const bots = {
  main: { id: 'main', name: 'Main', sessionId: 'main', createdAt: 1 },
  worker: { id: 'worker', name: '111', sessionId: 'worker', segments: [{ sessionId: 'old', endedAt: 2 }], createdAt: 1 },
  private: { id: 'private', name: 'Private', private: true, instructions: 'Do not expose this private responsibility.' },
}
const state = { version: 1, bots, rooms: { room: { id: 'room', name: 'Project', members: ['main', 'worker'], sessions: { worker: 'group-worker' } } }, questions: {}, closedViews: {}, exchangeTurns: {}, switching: {} }
const agents = new Map(['main', 'worker', 'group-worker', 'room', 'ordinary'].map(id => [id, { id, session: { id, seq: 100, header: {} } }]))
const effects = [], changes = [], libraries = new Map(), guards = [], masks = [], assembled = new Map()
let globalAssembly
const toolsOf = agent => {
  if (!agent) return undefined
  let library = libraries.get(agent.id)
  if (!library) {
    const tools = new Map()
    library = { tools, register: def => { tools.set(def.name, def); return () => tools.delete(def.name) },
      restrict: ({ deny }) => { masks.push([agent.id, deny]); return () => {} } }
    libraries.set(agent.id, library)
  }
  return library
}
const rt = {
  home, config: {}, state, teamTools: [], live: new Map(),
  chatOwners: new Map([['main', 'main'], ['worker', 'worker']]), groupOwners: new Map([['group-worker', { botId: 'worker', roomId: 'room' }]]),
  roomOwners: new Map([['room', 'room']]), pastOwners: new Map([['old', { botId: 'worker' }]]),
  botOf: id => bots[id], roomOf: id => state.rooms[id], chatOf: id => bots[id]?.sessionId,
  selfOf: id => rt.chatOwners.get(id) ?? rt.groupOwners.get(id)?.botId ?? rt.pastOwners.get(id)?.botId,
  isMain: id => id === 'main', isBotSession: id => rt.chatOwners.has(id) || rt.groupOwners.has(id),
  sessionOfRoom: room => room.id, statusOf: () => 'idle', isLocalAgentRef: ref => /^local-/.test(ref ?? ''),
  load: async () => {}, save: async () => { writeFileSync(join(home, 'state.json'), JSON.stringify(state)); changes.push(['save']) },
  readOnly: () => undefined, resolveAgent: async id => { if (!agents.has(id)) throw new Error('archived'); return agents.get(id) },
  applyModel: async () => {}, applyPermission: async () => {},
  moveSchedules: async (from, to) => changes.push(['schedules', from, to]), warn() {},
}
installTools(rt, {
  defineTool: definition => definition, effect: setup => effects.push(setup()), listAgents: () => [...agents.values()],
  agentTools: toolsOf, agentAssemble: agent => listener => { assembled.set(agent.id, listener); return () => assembled.delete(agent.id) },
  schemas: agent => [{ name: 'read' }, { name: 'subagent' }, { name: 'ask_user_question' }, ...[...(toolsOf(agent)?.tools.values() ?? [])].map(tool => ({ name: tool.name }))],
  guardTools: listener => guards.push(listener), onToolExecute() {}, onToolsChanged() {}, onAgentCreated() {},
  onAssemble: listener => { globalAssembly = listener }, onSessionEvent() {}, attachGoals() {},
})
const events = [
  { type: 'turn/start', seq: 1, data: { turn: 1 } },
  { type: 'user/message', seq: 2, data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Original request' }] } },
  { type: 'assistant/message', seq: 3, data: { message: { content: [{ type: 'text', text: 'Original answer' }] } } },
  { type: 'deliverables/presented', seq: 4, data: { turn: 1, callId: 'files', files: [{ path: '/fixture/report.txt', description: 'Report' }] } },
]
installParts(rt, {
  BlockAssembler: class {}, createUserMessage: message => message, tokenMeter: () => undefined,
  resolveModelInfo: async () => { throw new Error('history must not resolve a model') },
  stream: async function* () { throw new Error('history must not call a model') },
  compactionFor: () => undefined, compaction: () => undefined,
  effect: setup => effects.push(setup()), info() {}, flushSession: async () => {}, isUnloaded: () => false,
  archiveSession: async id => changes.push(['archive', id]), unarchiveSession: async id => changes.push(['unarchive', id]),
  workingDirectory: () => undefined, openTurnAt: () => undefined,
  pageMessages: async request => ({ records: request.beforeSeq === 1 ? [] : events.map(event => ({ event })), hasMore: false }),
  onAgentCreated() {}, onPreStep() {}, onAssemble() {}, onRequestError() {}, onSessionStop() {}, onSessionActivity() {}, onStatus() {}, onStream() {},
})
try {
  const worker = agents.get('worker'), room = agents.get('room'), ordinary = agents.get('ordinary')
  rt.hideBotUnusedTools(worker)
  rt.hideBotUnusedTools(room)
  rt.hideBotUnusedTools(ordinary)
  assert(toolsOf(worker).tools.has('ask_user'))
  assert(toolsOf(worker).tools.has('show_view'))
  assert.deepEqual([...toolsOf(room).tools.keys()], [], 'relay receives no unrelated team tools until its relay is installed')
  assert.equal(toolsOf(ordinary).tools.size, 0)
  assert(masks.some(([id, deny]) => id === 'worker' && deny.includes('subagent')))
  assert.equal(guards[0]({ agent: ordinary, name: 'subagent' }), undefined)
  assert.match(guards[0]({ agent: worker, name: 'subagent' }), /do not start subagents/)
  const roster = await toolsOf(worker).tools.get('list_bots').execute({}, { agent: worker })
  assert(roster.includes('Private'))
  assert(!roster.includes('Do not expose this private responsibility'))
  rt.addTeamTool({ name: 'group_relay' })
  rt.addTeamTool({ name: 'late_capability' })
  rt.hideBotUnusedTools(room)
  assert.deepEqual([...toolsOf(room).tools.keys()], ['group_relay'])
  assert(toolsOf(worker).tools.has('late_capability'))
  const filtered = await assembled.get('worker')({}, {}, async () => ({ sections: [{ name: 'team:policy' }, { name: 'bot-identity' }], tools: [{ name: 'subagent' }, { name: 'read' }] }))
  assert.deepEqual(filtered.sections.map(section => section.name), ['bot-identity'])
  assert.deepEqual(filtered.tools.map(tool => tool.name), ['read'])
  const own = await globalAssembly({}, { agent: ordinary }, async () => ({ sections: [{ name: 'team:policy' }], tools: [{ name: 'subagent' }] }))
  assert.equal(own.tools[0].name, 'subagent')
  let concluded = 0
  await toolsOf(worker).tools.get('ask_user').execute({ question: 'Proceed?', options: [{ label: 'Yes' }, { label: 'No' }] }, { agent: worker, callId: 'question', concludeTurn: () => concluded++ })
  assert.equal(concluded, 1)
  assert.equal(state.questions.worker.callId, 'question')
  const reply = questionReply(state.questions.worker, { selected: ['Yes'] })
  assert.equal(reply.source.kind, REPLY_KIND)
  assert.deepEqual(historyEntry({ type: 'user/message', data: { source: reply.source, content: [{ type: 'text', text: reply.text }] } }, false), { answer: false, who: 'user', text: '[Answer to question card] Proceed?\nAnswer: Yes', keepAnswers: true })
  assert.match(viewCardText({ title: 'Progress', view: { type: 'metric', label: 'Progress', value: '70%' } }), /70%/)
  const earlier = await rt.earlierPage('worker')
  const delivered = earlier.items.find(item => item.kind === 'files')
  assert.equal(delivered.sessionId, 'old')
  assert.equal(delivered.seq, 4)
  assert.equal(delivered.turn, 1)
  assert.equal(delivered.files[0].index, 0)
  assert.equal(delivered.files[0].path, '/fixture/report.txt')
  assert(earlier.items.some(item => item.text === 'Original answer'))
  changes.length = 0
  assert.equal(await rt.switchPart('worker', 'old'), true)
  assert.equal(bots.worker.sessionId, 'old')
  assert.deepEqual(bots.worker.segments.map(part => part.sessionId), ['worker'])
  assert.equal(rt.chatOwners.get('old'), 'worker')
  assert.equal(rt.pastOwners.get('worker').botId, 'worker')
  assert.equal(changes[0][0], 'unarchive')
  assert(changes.findIndex(change => change[0] === 'schedules') < changes.findIndex(change => change[0] === 'archive'))
  assert.deepEqual(state.switching, {})
} finally {
  for (const cleanup of effects.reverse()) await cleanup?.()
}
