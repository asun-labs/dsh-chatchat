import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, copyFileSync, chmodSync } from 'node:fs'
import { join, dirname, delimiter } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fakeContext } from '../fake-ctx.js'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
const home = process.env.HOME
const bin = join(home, 'bin')
mkdirSync(bin, { recursive: true })
const fixture = join(bin, 'fake-pi.mjs')
copyFileSync(new URL('./fake-pi.mjs', import.meta.url), fixture)
const executable = join(bin, process.platform === 'win32' ? 'pi.cmd' : 'pi')
writeFileSync(executable, process.platform === 'win32'
  ? `@echo off\r\n"${process.execPath}" "${fixture}" %*\r\n`
  : `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "$@"\n`)
if (process.platform !== 'win32') chmodSync(executable, 0o755)
process.env.PATH = [bin, dirname(process.execPath), process.env.PATH].join(delimiter)
const { install } = await import('../../src/host/local-agents/index.js')
const { LocalAgentAdapter } = await import('../../src/host/local-agents/adapter.js')
const { findExecutable } = await import('../../src/host/local-agents/discover.js')
assert.equal(findExecutable('pi'), executable)
const bots = {
  '111': { id: '111', model: 'local-pi-cli/default', permission: 'danger-full-access' },
  '222': { id: '222', model: 'local-pi-cli/default', permission: 'danger-full-access' },
}
const state = { bots, rooms: {} }
let adapter
const ctx = fakeContext()
ctx.llm = { registerAdapter(routes, value) {
  assert(routes.includes('local-pi-cli'))
  adapter = value
  return Object.assign(() => {}, { replace() {} })
} }
const rt = { ctx, state, home, groupOwners: new Map([['group-111', { roomId: 'room' }]]), teamTools: [],
  selfOf: id => id.endsWith('222') ? '222' : '111', botOf: id => bots[id], roomOf: () => undefined,
  resolveAgent: async id => ({ session: { id, header: { cwd: home } } }), load: async () => {}, save: async () => {},
}
install(rt)
assert(adapter instanceof LocalAgentAdapter)
assert(adapter instanceof LlmAdapter)
const collect = async stream => { let text = ''; for await (const chunk of stream) if (chunk.type === 'text-delta') text += chunk.text; return text }
const options = (id, name, input = '你好') => ({ sessionId: id, provider: 'local-pi-cli', model: 'default', messages: [
  { id: 'system', role: 'system', content: [{ type: 'text', text: `You are ${name}. Use your own identity, not lead.` }] },
  { id: `user:${input}`, role: 'user', content: [{ type: 'text', text: input }], source: { kind: 'user' } },
] })
try {
  console.log('phase: native adapter installed')
  const a = options('private-111', '111'), b = options('private-222', '222'), g = options('group-111', '111 in group')
  const [first, second, group] = await Promise.all([collect(adapter.stream(a)), collect(adapter.stream(b)), collect(adapter.stream(g))])
  console.log('phase: three isolated answers received')
  assert.match(first, /You are 111/); assert(!first.includes('You are 222'))
  assert.match(second, /You are 222/); assert.match(group, /111 in group/)
  const records = state.localAgents.sessions
  assert.equal(new Set(Object.values(records).map(record => record.cliSessionId)).size, 3)
  assert(Object.values(records).every(record => record.route === 'local-pi-cli'))
  bots['222'].permission = 'workspace-write'
  const previous = adapter.live.get('private-222').engineSession.child
  await assert.rejects(collect(adapter.stream(options('private-222', '222', 'restricted-input'))), error => error.code === 'LOCAL_AGENT_PERMISSION')
  assert(previous.exitCode !== null || previous.signalCode !== null)
  console.log('phase: unsupported permissions rejected')
  bots['222'].permission = 'danger-full-access'
  await assert.rejects(collect(adapter.stream(options('private-222', '222', 'reject-input'))), error => error.code === 'LOCAL_AGENT_SIGNIN')
  console.log('Native DSH adapter: Pi routing, two Bots, private/group isolation, permissions and sign-in errors passed')
} finally { await ctx.dispose() }
