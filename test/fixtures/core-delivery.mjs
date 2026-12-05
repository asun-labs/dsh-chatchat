import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { installDelivery, installGroupLog, installRequests, MESSAGE_INLINE_MAX, SOURCE_KIND } from './core.mjs'

const home = join(process.cwd(), 'delivery-fixture')
mkdirSync(join(home, 'group-logs'), { recursive: true })
const statePath = join(home, 'state.json')
const bots = [{ id: 'main', name: 'Main' }, { id: 'worker', name: 'Worker', template: { id: 'fixture' } }]
const state = { exchanges: [], requests: {} }
const ordered = [], messages = [], prepared = [], files = new Map(), sessions = new Map(), effects = []
const nativeFailure = Object.assign(new Error('native flush refused'), { code: 'fixture/flush' })
let created, roomLine, rejectFlush = false, readOnly
const rt = {
  home, state,
  config: { botTemplates: { prepareAgent: async request => prepared.push(request) } },
  botOf: id => bots.find(bot => bot.id === id), selfOf: id => id === 'group-worker' ? 'worker' : id,
  chatOf: id => id, roomOf: id => id === 'room' ? { id, name: 'Project' } : undefined,
  hideBotUnusedTools: agent => ordered.push(['tools', agent.session.id]),
  ensureCapabilities: async id => ordered.push(['capabilities', id]),
  load: async () => {}, readOnly: () => readOnly,
  own: (object, key) => Object.hasOwn(object, key) ? object[key] : undefined,
  save: async () => writeFileSync(statePath, JSON.stringify(state)),
  warn() {},
  onRoomLine: listener => { roomLine = listener; return () => { roomLine = undefined } },
  recentGroupLines: async () => [{ seq: 1, text: 'cached old line' }, { seq: 2, text: 'recent line' }],
}
const port = {
  createUserMessage: message => message,
  onAgentCreated: handler => { created = handler },
  resolveSession: async id => {
    if (id === 'missing') return { error: { message: 'Native session unavailable', code: 'fixture/missing' } }
    if (!sessions.has(id)) sessions.set(id, {
      id, session: { id }, followup: message => messages.push({ id, message, steer: false }),
      steer: message => messages.push({ id, message, steer: true }),
    })
    return { agent: sessions.get(id) }
  },
  flushSession: async session => { ordered.push(['flush', session.id]); if (rejectFlush) throw nativeFailure },
  saveFile: async request => {
    const file = { id: String(files.size), name: request.name }
    files.set(file.id, request.data)
    return file
  },
  readFileStream: async function* (file) {
    const bytes = files.get(file.id)
    // Split inside Unicode code points, not only at ASCII boundaries.
    for (let at = 0; at < bytes.length; at += 3) yield bytes.slice(at, at + 3)
  },
}
installDelivery(rt, port)
installRequests(rt)
installGroupLog(rt, { effect: setup => effects.push(setup()) })
try {
  await created({ agent: { id: 'worker' } })
  assert.equal(prepared[0].initializing, true)
  assert.equal(prepared[0].bot.id, 'worker')
  const request = rt.requestIdentity({ caller: 'main', context: 'main-chat', name: 'work-once', payload: { text: 'Do the work' } })
  const send = () => rt.deliver({ fromId: 'main', toId: 'worker', text: 'Do the work', role: 'request', exchangeId: 'work' })
  const admitted = await Promise.all([rt.admitRequest(request, send), rt.admitRequest(request, send)])
  assert.deepEqual(admitted.map(result => result.status), ['sent', 'replay'])
  assert.equal(messages.length, 1)
  assert.deepEqual(ordered.slice(0, 3), [['capabilities', 'worker'], ['tools', 'worker'], ['flush', 'worker']])
  assert.equal(prepared.at(-1).initializing, undefined)
  assert.equal(messages[0].message.source.kind, SOURCE_KIND)
  assert.equal(messages[0].message.source.senderName, 'Main')
  assert.equal(state.exchanges.length, 1)
  assert.equal(state.exchanges[0].id, 'work')

  // The saved receipt remains authoritative after a restart; a pending outcome cannot be resent.
  const restored = { ...rt, state: JSON.parse(readFileSync(statePath, 'utf8')) }
  installRequests(restored)
  const duplicate = () => { throw new Error('restart must not duplicate work') }
  assert.deepEqual(await restored.admitRequest(request, duplicate), { status: 'replay', receipt: 'work' })
  restored.state.requests[request.key].outcome = 'pending'
  assert.deepEqual(await restored.admitRequest(request, duplicate), { status: 'uncertain' })
  const conflict = rt.requestIdentity({ caller: 'main', context: 'main-chat', name: 'work-once', payload: { text: 'Other work' } })
  assert.deepEqual(await rt.admitRequest(conflict, duplicate), { status: 'conflict' })

  await rt.deliver({ toId: 'worker', sessionId: 'group-worker', text: 'Read next step', role: 'room', roomId: 'room', steer: true })
  assert.equal(messages.at(-1).id, 'group-worker')
  assert.equal(messages.at(-1).steer, true)
  assert.equal(state.exchanges.length, 1, 'group steering does not add a duplicate private exchange')
  const text = '资料🙂'.repeat(Math.ceil(MESSAGE_INLINE_MAX / 4) + 1)
  const long = await rt.attachLong(text, 'message.txt')
  assert.equal(long.length, text.length)
  assert.equal(new TextDecoder().decode(files.get(long.files[0].id)), text)
  assert.deepEqual(await rt.fileText(long.files[0]), { text, whole: true })
  assert.deepEqual(await rt.exchangeText({ text: 'head only', length: text.length, files: long.files }), { text, whole: true })
  const short = await rt.attachLong('short', 'short.txt')
  assert.deepEqual(short, { text: 'short', files: [] })
  assert.equal(files.size, 1)
  const noAttachments = { ...rt }
  installDelivery(noAttachments, { ...port, saveFile: async () => undefined, readFileStream: undefined })
  assert.equal(await noAttachments.attachLong(text, 'message.txt'), undefined)
  assert.equal(await noAttachments.fileText(long.files[0]), undefined)
  await assert.rejects(rt.resolveAgent('missing'), error => error.code === 'fixture/missing')
  rejectFlush = true
  await assert.rejects(rt.deliver({ toId: 'worker', text: 'Cannot persist', role: 'request', exchangeId: 'failed' }), error => error === nativeFailure)
  assert(!state.exchanges.some(entry => entry.id === 'failed'), 'failed flush must not be recorded as delivered')
  rejectFlush = false

  const path = join(home, 'group-logs', 'room.jsonl')
  const old = JSON.stringify({ seq: 1, text: 'persisted old line' }) + '\n'
  writeFileSync(path, old + '{"seq":')
  assert.deepEqual((await rt.groupLinesAfter('room')).map(line => line.text), ['persisted old line', 'recent line'])
  writeFileSync(path, old)
  roomLine({ id: 'room', name: 'Project' }, { seq: 3, text: 'Durable group result' })
  assert.equal((await rt.groupLine('room', 3)).text, 'Durable group result')
  assert.deepEqual((await rt.groupLinesAfter('room', 1)).map(line => line.seq), [2, 3])
  assert.deepEqual((await rt.searchGroupLog('room', 'GROUP result')).map(line => line.seq), [3])
  readOnly = 'lock held elsewhere'
  roomLine({ id: 'room', name: 'Project' }, { seq: 4, text: 'Must not write' })
  rt.dropGroupLog('room')
  assert.equal(await rt.groupLine('room', 4), undefined)
  assert.equal((await rt.groupLine('room', 3)).text, 'Durable group result')
} finally {
  for (const cleanup of effects.reverse()) await cleanup?.()
}
