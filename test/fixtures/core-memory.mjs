import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { installMemory } from './core.mjs'

// Runs from a disposable bundle without DSH or node_modules on its import path.
const home = join(process.cwd(), 'memory-fixture')
const memory = join(home, 'memory')
const bots = [{ id: 'main', name: 'Main' }, { id: 'private', name: 'Private' }]
const room = { id: 'room', name: 'Project', members: bots.map(bot => bot.id), admin: 'main', seq: 3 }
const ownPath = join(memory, 'bots', 'private', 'MEMORY.md')
mkdirSync(join(memory, 'bots', 'private'), { recursive: true })
const oldText = '# Memory\n\nA note written by hand.\n\n- Prefers concise replies [added: 2026-10-01]\n\n## Index\n'
writeFileSync(ownPath, oldText)
const effects = [], warnings = [], requests = []
let section, preStep, status
const rt = {
  home, config: {}, teamTools: [], state: { prefs: {}, bots: Object.fromEntries(bots.map(bot => [bot.id, bot])), rooms: { room } },
  groupOwners: new Map([['room-private', { roomId: 'room', botId: 'private' }]]), pastOwners: new Map(),
  botOf: id => bots.find(bot => bot.id === id), findBot: name => bots.find(bot => bot.name === name),
  selfOf: id => id === 'room-private' ? 'private' : id,
  roomOf: id => id === room.id ? room : undefined,
  isMain: id => id === 'main', isPrivate: id => id === 'private',
  isBotSession: id => bots.some(bot => bot.id === id) || id === 'room-private',
  chatOf: id => id, sessionOfRoom: group => group.id,
  partsOf: id => [{ sessionId: id }], eventsBackwards: async function* () {},
  clock: () => '12:00', load: async () => {}, readOnly: () => undefined,
  desiredModel: async () => 'fixture/model', defaultModel: async () => 'fixture/model',
  warn: (...args) => warnings.push(args),
}
class MemoryError extends Error { constructor(message, code) { super(message); this.code = code } }
class Assembler {
  text = ''
  finish = { kind: 'stop' }
  push(chunk) { this.text += chunk.text }
  blocks() { return [{ type: 'text', text: this.text }] }
}
installMemory(rt, {
  HarnessError: MemoryError, BlockAssembler: Assembler,
  defineTool: tool => tool, createUserMessage: message => message, output: {},
  effect: setup => effects.push(setup()),
  registerPromptSection: value => { section = value },
  onPreStep: handler => { preStep = handler }, onStatus: handler => { status = handler },
  resolveModelInfo: async () => ({}),
  stream: async function* (request) { requests.push(request); yield { text: 'Fixture response' } },
})
const tool = (name, args, id = 'private') => rt.teamTools.find(tool => tool.name === name).execute(args, { agent: { id } })
try {
  assert.equal(typeof preStep, 'function')
  assert.equal(typeof status, 'function')
  assert.equal(readFileSync(ownPath, 'utf8'), oldText, 'installation must leave the old memory untouched')
  assert.match(await tool('recall', {}), /Prefers concise replies/)
  const frozen = section.text({ scope: { session: { id: 'private' } } })
  await tool('remember', { text: 'Uses a private project notebook' })
  assert.equal(section.text({ agent: { id: 'private' } }), frozen, 'the existing session keeps its frozen prompt')
  rt.renewMemory('private')
  assert.match(section.text({ scope: { id: 'private' } }), /private project notebook/)
  assert.match(readFileSync(ownPath, 'utf8'), /A note written by hand/)
  const journalPath = join(memory, 'journal.jsonl')
  assert.match(readFileSync(join(memory, 'bots', 'private', 'journal.jsonl'), 'utf8'), /private project notebook/)
  assert(!existsSync(journalPath) || !readFileSync(journalPath, 'utf8').includes('private project notebook'))
  await assert.rejects(tool('remember', { text: 'Only an admin may write this', scope: 'team' }), error => error.code === 'memory/refused')
  await assert.rejects(tool('remember', { text: 'the root password is hunter2' }), error => error.code === 'memory/refused')
  await tool('remember', { text: 'The group chose weekly reviews' }, 'room-private')
  assert.match(readFileSync(join(memory, 'groups', 'room', 'MEMORY.md'), 'utf8'), /weekly reviews/)
  assert(!String(await tool('recall', {})).includes('weekly reviews'), 'own conversations must not read group-only facts')
  assert.match(await tool('recall', {}, 'room-private'), /weekly reviews/)
  assert.match(await tool('recall', { scope: 'Private' }, 'main'), /private/)
  assert(!String(await tool('recall', { scope: 'Private' }, 'main')).includes('private project notebook'))

  // A previously accepted write must finish before a read, without changing its record format.
  const pendingPath = join(memory, 'pending.json')
  const recovered = '# Memory\n\n- Recovered accepted change\n\n## Index\n'
  writeFileSync(pendingPath, JSON.stringify({ id: 'recover', time: '2026-10-01', op: 'add', scope: 'bot:private',
    steps: [{ action: 'write', path: 'bots/private/MEMORY.md', text: recovered }],
    row: { id: 'recover', time: '2026-10-01', op: 'add', scope: 'bot:private', actor: 'private', after: 'Recovered accepted change' },
  }))
  assert.match(await tool('recall', {}), /Recovered accepted change/)
  assert.equal(readFileSync(ownPath, 'utf8'), recovered)
  assert(!existsSync(pendingPath))
  writeFileSync(pendingPath, '{unfinished')
  await assert.rejects(tool('remember', { text: 'Must not overwrite interrupted data' }), error => error.code === 'memory/failed')
  assert.equal(readFileSync(ownPath, 'utf8'), recovered)
  assert.equal(readFileSync(pendingPath, 'utf8'), '{unfinished')
  assert.equal(await rt.botShot(bots[0], 'system', 'question', { sessionId: 'main' }), 'Fixture response')
  assert.equal(requests.length, 1)
  assert.equal(requests[0].sessionId, 'main')
  assert.equal(requests[0].provider, 'fixture')
} finally {
  for (const cleanup of effects.reverse()) await cleanup?.()
}
