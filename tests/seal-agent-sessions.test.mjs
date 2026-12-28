import { test } from 'node:test'
import assert from 'node:assert/strict'
import { indexRoster, officeSessionRows, sealAgentSessions } from '../src/client/sources.js'

test('Seal Agent folder projects native sessions without stealing Bot, room or DSH Agent sessions', () => {
  const roster = indexRoster({
    bots: [{ id: 'bot', parts: ['bot', 'bot-next'] }],
    rooms: [{ id: 'room', ownParts: ['room-old'] }],
    agents: [{ id: 'agent', sessions: ['agent-chat'] }], sections: [],
  })
  const list = { ids: ['seal-old', 'bot', 'bot-next', 'room', 'room-old', 'agent-chat', 'child', 'seal-new'], byId: {
    'seal-old': { id: 'seal-old', updatedAt: 1 }, bot: { id: 'bot' }, 'bot-next': { id: 'bot-next' },
    room: { id: 'room' }, 'room-old': { id: 'room-old' }, 'agent-chat': { id: 'agent-chat' },
    child: { id: 'child', origin: 'subagent' }, 'seal-new': { id: 'seal-new', updatedAt: 2 },
  } }
  assert.deepEqual(sealAgentSessions(list, roster, new Set(['seal-old'])).map(row => row.id), ['seal-new'])
  assert.equal(list.ids.length, 8)
})

test('办公会话保留当前空白主会话，排除侧会话、历史空白、团队及默认归档项', () => {
  const roster = indexRoster({
    bots: [{ id: 'bot', parts: ['bot', 'part'] }], rooms: [{ id: 'room' }],
    agents: [{ id: 'agent', sessions: ['owned'] }], sections: [],
  })
  const rows = [
    { id: 'bot' }, { id: 'part' }, { id: 'room' }, { id: 'owned' }, { id: 'team' },
    { id: 'draft', blank: true }, { id: 'old', blank: true }, { id: 'archived' },
    { id: 'side', origin: 'side', parentId: 'draft' },
    { id: 'child', origin: 'subagent', parentId: 'side', retainedBy: { mainView: 1 } },
    { id: 'hi', title: '打招呼', updatedAt: 10 },
  ]
  const list = { ids: rows.map(row => row.id), byId: Object.fromEntries(rows.map(row => [row.id, row])) }
  const visible = filter => officeSessionRows(list, roster, new Set(['team']), ['archived'], filter).map(row => row.id)
  assert.deepEqual(visible(), ['draft', 'hi'])
  assert.deepEqual(visible('show'), ['draft', 'hi', 'archived'])
  assert.deepEqual(visible('only'), ['archived'])
  list.byId.side.parentId = 'child'
  assert.deepEqual(visible(), ['hi'])
  assert.equal(list.byId.old.blank, true)
})
