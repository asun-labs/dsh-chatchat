import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { build } from 'esbuild'
import * as core from '../src/core/index.js'
import { LlmAdapter, LlmError } from '@deepseek-ai/dsh-llm'
import { LocalAgentAdapter } from '../src/host/local-agents/adapter.js'

const modules = ['constants.js', 'text.js', 'avatar.js', 'links.js', 'steward.js', 'conversation-parts.js', ...['engines', 'discover', 'jsonrpc', 'mcp', 'acp', 'codex', 'claude', 'pi'].map(name => `local-agents/${name}.js`)]

test('existing Host entries retain the same core exports and module instances', async () => {
  for (const name of modules) {
    const previous = await import(`../src/host/${name}`)
    const extracted = await import(`../src/core/${name}`)
    assert.deepEqual(Object.keys(previous), Object.keys(extracted), name)
    for (const key of Object.keys(previous)) {
      assert.equal(previous[key], extracted[key], `${name}: ${key}`)
      assert.equal(core[key], extracted[key], `core entry: ${key}`)
    }
  }
  for (const name of ['im-platforms', 'mentions', 'history-deliveries', 'group-replies']) {
    const shared = await import(`../src/shared/${name}.js`)
    const extracted = await import(`../src/core/shared/${name}.js`)
    assert.deepEqual(Object.keys(shared), Object.keys(extracted))
    for (const key of Object.keys(shared)) assert.equal(shared[key], extracted[key])
  }
  const client = await import('../src/client/sources.js')
  const clientCore = await import('../src/core/client/sources.js')
  // The Office list projection belongs to the plugin, not the shared Core.
  const { officeSessionRows, ...shared } = client
  assert.equal(typeof officeSessionRows, 'function')
  assert.deepEqual(Object.keys(shared), Object.keys(clientCore))
  for (const key of Object.keys(shared)) assert.equal(shared[key], clientCore[key])
  for (const name of ['memory-entries', 'memory-search', 'memory-copy', 'memory-pending', 'prompt-context']) {
    const host = await import(`../src/host/${name}.js`)
    const extracted = await import(`../src/core/${name}.js`)
    assert.deepEqual(Object.keys(host), Object.keys(extracted), name)
    for (const key of Object.keys(host)) assert.equal(host[key], extracted[key], `${name}: ${key}`)
  }
  for (const name of ['groups', 'roster', 'resume', 'goals', 'memory', 'requests', 'group-log', 'delivery', 'turns', 'prompt', 'permissions', 'privacy', 'folders', 'models', 'tools', 'parts', 'agents', 'approvals', 'steer']) {
    const host = await import(`../src/host/${name}.js`)
    const extracted = await import(`../src/core/${name}.js`)
    assert.deepEqual(Object.keys(host), Object.keys(extracted), name)
    for (const key of Object.keys(host).filter(key => key !== 'install')) assert.equal(host[key], core[key], `${name}: ${key}`)
  }
})

test('client state and actions run without DOM, React or DSH and use explicit Host capabilities', async () => {
  const entry = fileURLToPath(new URL('../src/core/client/index.js', import.meta.url))
  const result = await build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'browser', write: false, metafile: true })
  for (const input of Object.keys(result.metafile.inputs)) {
    if (input.startsWith('<define:')) continue
    const path = input.replaceAll('\\', '/')
    assert(path.startsWith('src/core/client/') || path.startsWith('lib/core/dist/'), input)
  }
  for (const output of Object.values(result.metafile.outputs)) assert.deepEqual(output.imports, [])
  const uiCore = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64'))
  const bot = { id: 'worker', sessionId: 'current', parts: ['earlier'], hidden: true }
  const value = uiCore.indexRoster({ ...uiCore.EMPTY_ROSTER, bots: [bot], rooms: [], agents: [{ id: 'native', sessions: ['ordinary'] }] })
  assert.equal(value.byId.earlier, bot)
  assert.equal(value.byId.current, bot)
  assert.equal(value.byId.worker, bot, 'hidden is a display choice, not deletion from the model')
  assert(uiCore.isAgentSession(uiCore.EMPTY_ROSTER, new Set(['ordinary']), 'ordinary'))
  assert(!uiCore.isAgentSession(value, new Set(['stale']), 'stale'))
  const roster = uiCore.createSource(value), ui = uiCore.createSource({}), live = uiCore.createSource({})
  const cards = uiCore.createSource({}), heldCards = uiCore.createSource({}), turnClock = uiCore.createSource({})
  const calls = [], errors = []
  let picker
  const actions = uiCore.teamActions({
    roster, ui, live, cards, heldCards, turnClock, partFor: id => value.byId[id]?.sessionId ?? id,
    call: async (endpoint, payload) => { calls.push([endpoint, payload]); return endpoint === 'folders' ? { picker: 'browse' } : 'accepted' },
    after: promise => promise, directoryPicker: () => picker, noteClientError: (...args) => errors.push(args),
  })
  await actions.send('earlier', 'Hello')
  assert.deepEqual(calls.at(-1), ['send', { sessionId: 'current', text: 'Hello' }])
  assert.equal((await actions.folders()).picker, 'browse')
  await actions.folderPick()
  assert.equal(calls.at(-1)[0], 'folder-pick')
  picker = async () => '/selected'
  assert.equal((await actions.folders()).picker, 'native')
  const requests = calls.length
  assert.equal(await actions.folderPick(), '/selected')
  assert.equal(calls.length, requests, 'native picking must not also call the server picker')
  actions.noteHeldCard('current', 'question', 'same-id', 1)
  actions.noteHeldCard('current', 'secret', 'same-id', 1)
  assert.equal(Object.keys(heldCards.getSnapshot().current).length, 2)
  actions.noteHeldCard('current', 'question', 'same-id', -1)
  assert.equal(Object.keys(heldCards.getSnapshot().current).length, 1)
  const error = new Error('fixture error')
  actions.reportError(error, 'fixture')
  assert.deepEqual(errors, [['fixture', error]])
  assert.equal(ui.getSnapshot().toast.text, 'fixture error')
})

test('DSH binds its native adapter defaults and typed errors to the same core lifecycle', async () => {
  const adapter = new LocalAgentAdapter({ customAgents: () => [] })
  try {
    assert(adapter instanceof LlmAdapter)
    assert.equal(typeof adapter.prepareCall, 'function')
    const image = { width: 20, height: 30, bytes: 40 }
    assert.deepEqual(adapter.imageRequestTarget('', '', image), LlmAdapter.prototype.imageRequestTarget('local-codex-cli', 'default', image))
    assert.throws(() => adapter.engine('missing'), error => error instanceof LlmError && error.code === 'NO_ADAPTER')
  } finally { await adapter.dispose() }
})

test('core runs teams, CLI sessions and recovery without DSH, Host source or npm runtime dependencies', async () => {
  const home = mkdtempSync(join(tmpdir(), 'chatchat-boundary-'))
  try {
    const entry = fileURLToPath(new URL('../src/core/index.js', import.meta.url))
    const result = await build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', packages: 'bundle', write: false, metafile: true })
    for (const input of Object.keys(result.metafile.inputs)) {
      if (input.startsWith('<define:')) continue
      const path = input.replaceAll('\\', '/')
      assert(path.startsWith('src/core/') || path.startsWith('lib/core/dist/'), input)
    }
    for (const output of Object.values(result.metafile.outputs)) {
      for (const dependency of output.imports) assert(dependency.path.startsWith('node:'), dependency.path)
    }
    const runtime = join(home, 'core.mjs')
    writeFileSync(runtime, result.outputFiles[0].text)
    const fixture = fileURLToPath(new URL('../test/fixtures/fake-acp.mjs', import.meta.url))
    writeFileSync(join(home, 'fake-acp.mjs'), readFileSync(fixture))
    for (const name of ['core-boundary', 'core-memory', 'core-delivery', 'core-turns', 'core-profile', 'core-models', 'core-conversation', 'core-control']) {
      writeFileSync(join(home, `${name}.mjs`), readFileSync(new URL(`../test/fixtures/${name}.mjs`, import.meta.url)))
    }
    const env = Object.fromEntries(['SystemRoot', 'WINDIR', 'ComSpec', 'PATH', 'PATHEXT'].filter(key => process.env[key]).map(key => [key, process.env[key]]))
    Object.assign(env, { HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, DSH_HOME: join(home, '.dsh'), CLAUDE_CONFIG_DIR: join(home, '.claude'), CODEX_HOME: join(home, '.codex'), PI_CODING_AGENT_DIR: join(home, '.pi'), XDG_CONFIG_HOME: home, XDG_DATA_HOME: home, XDG_CACHE_HOME: home, TEMP: home, TMP: home })
    const child = spawnSync(process.execPath, ['core-boundary.mjs'], { cwd: home, env, encoding: 'utf8', timeout: 10000, windowsHide: true })
    assert.equal(child.status, 0, child.stderr || child.error?.message)
  } finally { rmSync(home, { recursive: true, force: true, maxRetries: 5 }) }
})
