import assert from 'node:assert/strict'
import { writeFileSync, unlinkSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { hostname } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { install } from '../../src/host/store.js'

const home = process.env.HOME, statePath = join(home, 'state.json'), lockPath = join(home, 'state.lock')
const root = new Context(), calls = [], events = []
class Backend extends LlmAdapter {
  async resolveModel(provider, id) { return { provider, id, name: id, inputModalities: ['text'], context: { contextWindow: 100000 } } }
  async *stream(options) {
    calls.push(options.sessionId)
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'Fixture answer' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Fixture answer' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}
const until = async check => { const end = Date.now() + 10000; while (Date.now() < end) { if (check()) return; await delay(10) } assert.fail('Native team writer check did not settle') }
try {
  await mountAgentLoopTestDependencies(root)
  await root.plugin(JsonlPersistence, { root: join(home, 'sessions'), compression: 'none' })
  root.llm.registerAdapter(['fixture'], new Backend())
  await mountAgentLoopTestHarness(root)
  root.on('session/event', (session, event) => events.push({ id: String(session.id), event }))
  writeFileSync(statePath, JSON.stringify({ version: 1, bots: { bot: { id: 'bot', name: 'Fixture Bot', segments: [{ sessionId: 'past-bot' }] } },
    rooms: { room: { id: 'room', name: 'Fixture group', named: true, members: ['bot'], sessions: { bot: 'group-member' }, parts: [{ sessionId: 'past-room' }] } },
    mainBotIds: [], prefs: { retained: true }, unknownField: 'preserved' }))
  const rt = { ctx: root, home, statePath, warn() {}, autoRoomName: () => 'Fixture group' }
  install(rt)
  await rt.load()
  const before = readFileSync(statePath, 'utf8')
  writeFileSync(lockPath, JSON.stringify({ pid: process.ppid, host: hostname(), token: 'other-live-owner', since: Date.now() }))
  await rt.refresh()
  assert.match(rt.readOnly(), /another dsh/)
  const prompt = async id => {
    const agent = await root.agentLoop.create(SessionId(id), { provider: 'fixture', model: 'default' }, { cwd: home })
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Isolated ownership fixture' }] }))
    await until(() => events.some(row => row.id === id && row.event.type === 'turn/end'))
    return agent
  }
  for (const id of ['bot', 'past-bot', 'group-member', 'room', 'past-room']) await prompt(id)
  assert.deepEqual(calls, [], 'native follow-up execution must not reach any backend while another host owns the team')
  assert.equal(readFileSync(statePath, 'utf8'), before, 'read-only native execution attempts cannot change the saved team')
  await prompt('ordinary')
  assert.deepEqual(calls, ['ordinary'], 'an ordinary DSH session keeps its native execution')
  unlinkSync(lockPath)
  await rt.refresh()
  assert.equal(rt.readOnly(), undefined)
  const agent = root.agents.get(SessionId('bot'))
  const ended = events.filter(row => row.id === 'bot' && row.event.type === 'turn/end').length
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Resume after safe handover' }] }))
  await until(() => events.filter(row => row.id === 'bot' && row.event.type === 'turn/end').length > ended)
  assert.deepEqual(calls, ['ordinary', 'bot'], 'execution may resume only after this host has reacquired the team')
  assert.equal(JSON.parse(readFileSync(statePath, 'utf8')).unknownField, 'preserved')
  console.log('Native pre-step ownership gates Bot/group/old-part follow-ups; ordinary sessions and explicit handover remain usable')
} finally { await root.fiber.dispose() }
