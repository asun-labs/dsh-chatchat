import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, readFileSync, chmodSync } from 'node:fs'
import { dirname, delimiter, join } from 'node:path'
import { fakeContext } from '../fake-ctx.js'
import { install } from '../../src/host/local-agents/index.js'

const home = process.env.HOME, bin = join(home, 'bin'), trace = join(home, 'images.jsonl')
mkdirSync(bin, { recursive: true })
const routes = { acp: ['opencode', 'local-opencode'], codex: ['codex', 'local-codex-cli'], claude: ['claude', 'local-claude-code'], pi: ['pi', 'local-pi-cli'] }
for (const [kind, [command]] of Object.entries(routes)) {
  const wrapper = join(bin, `${command}.mjs`)
  writeFileSync(wrapper, `process.env.CHATCHAT_TEST_TRACE = ${JSON.stringify(trace)}\nprocess.env.CHATCHAT_TEST_RESULT = 'image accepted'\nawait import(${JSON.stringify(new URL(`./fake-${kind}.mjs`, import.meta.url).href)})\n`)
  const executable = join(bin, process.platform === 'win32' ? `${command}.cmd` : command)
  writeFileSync(executable, process.platform === 'win32' ? `@echo off\r\n"${process.execPath}" "${wrapper}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${wrapper}" "$@"\n`)
  if (process.platform !== 'win32') chmodSync(executable, 0o755)
}
process.env.PATH = [bin, dirname(process.execPath), process.env.PATH].join(delimiter)
const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
const ref = { attachmentId: 'fixture-image', mediaType: 'image/png', bytes: bytes.length, width: 1, height: 1, name: 'fixture.png' }
let readable = true, reads = 0
const ctx = fakeContext({ services: { attachments: {
  imageHostPath: input => { assert.deepEqual(input, ref); return join(home, 'normalized-readonly.png') },
  readImageRequest: async (input, target, signal) => {
    signal?.throwIfAborted()
    assert.deepEqual(input, ref)
    assert.deepEqual(target, adapter.imageRequestTarget(activeProvider, 'default', ref))
    if (!readable) throw Object.assign(new Error('Fixture image is missing'), { code: 'ATTACHMENT_NOT_FOUND' })
    reads++
    return { data: bytes, mediaType: 'image/png', width: 1, height: 1 }
  },
} } })
let adapter, activeProvider
ctx.llm.registerAdapter = (_routes, value) => { adapter = value; return Object.assign(() => {}, { replace() {} }) }
const bots = Object.fromEntries(Object.entries(routes).map(([id, [, route]]) => [id, { id, model: `${route}/default`, permission: 'danger-full-access' }]))
const rt = { ctx, home, state: { bots }, groupOwners: new Map(), teamTools: [], selfOf: id => id, botOf: id => bots[id], roomOf: () => undefined,
  resolveAgent: async id => ({ session: { id, header: { cwd: home } } }), load: async () => {}, save: async () => {} }
install(rt)
const image = { type: 'image', attachment: ref }
const user = (id, content) => ({ id, role: 'user', source: { kind: 'user' }, content })
const run = options => Array.fromAsync(adapter.stream(options))
const captured = kind => readFileSync(trace, 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(call => call.engine === kind)
try {
  for (const [kind, [, provider]] of Object.entries(routes)) {
    activeProvider = provider
    assert((await adapter.resolveModel(provider, 'default')).inputModalities.includes('image'))
    const options = { sessionId: kind, provider, model: 'default', messages: [user('first', [{ type: 'text', text: 'Look at this' }, image])] }
    await run(options)
    options.messages.push(user('second', [image]))
    await run(options)
    for (const call of captured(kind)) {
      const blocks = kind === 'codex' ? call.input : kind === 'claude' ? call.content : kind === 'pi' ? call.images : call.prompt
      const images = blocks.filter(block => block.type === 'image')
      assert.equal(images.length, 1, `${kind} must receive one image per native prompt`)
      if (kind === 'codex') assert.equal(images[0].url, `data:image/png;base64,${bytes.toString('base64')}`)
      else if (kind === 'claude') assert.deepEqual(images[0].source, { type: 'base64', media_type: 'image/png', data: bytes.toString('base64') })
      else assert.deepEqual(images[0], { type: 'image', mimeType: 'image/png', data: bytes.toString('base64') })
    }
    const before = reads
    options.messages.push(user('offloaded', [{ ...image, offloaded: true }]))
    await run(options)
    assert.equal(reads, before, 'offloaded images retain their handle and do not load bytes')
    assert.match(JSON.stringify(captured(kind).at(-1)), /omitted to fit request image limits/)
    readable = false
    options.messages.push(user('missing', [image]))
    await assert.rejects(run(options), /Fixture image is missing/)
    assert.equal(rt.state.localAgents.sessions[kind].handedId, 'offloaded')
    readable = true
    await run(options)
    assert.equal(captured(kind).length, 4)
  }
  const checked = { sessionId: 'codex', provider: routes.codex[1], model: 'default', messages: [user('abort-image', [image])], signal: AbortSignal.abort() }
  const saved = rt.state.localAgents.sessions.codex.handedId
  await assert.rejects(run(checked), error => error.name === 'AbortError')
  assert.equal(rt.state.localAgents.sessions.codex.handedId, saved)
  const get = ctx.get
  ctx.get = () => undefined
  await assert.rejects(run({ ...checked, signal: undefined }), error => error.code === 'UNSUPPORTED_CONTENT')
  assert.equal(rt.state.localAgents.sessions.codex.handedId, saved)
  ctx.get = get
  console.log('Native DSH local adapter: ACP, Codex, Claude, Pi image formats, image-only follow-up, offload handles and retry passed')
} finally { await ctx.dispose() }
