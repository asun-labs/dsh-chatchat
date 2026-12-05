import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
const args = process.argv.slice(2)
const option = key => args[args.indexOf(key) + 1]
if (args.includes('--version')) { console.log(args.includes('--old') ? '0.57.0' : '1.8.0'); process.exit() }
const folder = option('--session-dir')
mkdirSync(folder, { recursive: true })
const file = args.includes('--session') ? option('--session') : join(folder, `session-${process.pid}.jsonl`)
let count = args.includes('--session') ? Number(readFileSync(file, 'utf8')) : 0
if (!args.includes('--lazy-session')) writeFileSync(file, String(count))
const state = { sessionFile: file, isStreaming: false, isCompacting: false, pendingMessageCount: 0 }
let servers
let rejectedOnce = false
let lateNotify = false
if (args.includes('--extension')) (await import(pathToFileURL(option('--extension')).href)).default({ registerMcpServer: (_name, config) => { servers = config } })
const send = frame => {
  const bytes = Buffer.from(JSON.stringify(frame) + '\r\n')
  for (let i = 0; i < bytes.length; i += 7) process.stdout.write(bytes.subarray(i, i + 7))
}
const ended = text => {
  text = process.env.CHATCHAT_TEST_RESULT ?? text
  if (!text.includes('full-only-input')) send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: text } })
  send({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text }], usage: { input: 11, output: 3, cacheRead: 2, cacheWrite: 0 } } })
  state.isStreaming = false
  send({ type: 'agent_end' })
  send({ type: 'agent_settled' })
}
let rest = ''
process.stdin.setEncoding('utf8')
process.stdin.on('end', () => process.exit())
process.stdin.on('data', data => {
  rest += data
  let at
  while ((at = rest.indexOf('\n')) !== -1) {
    const frame = JSON.parse(rest.slice(0, at)); rest = rest.slice(at + 1)
    void handle(frame).catch(error => { console.error(error); process.exit(2) })
  }
})
async function handle(frame) {
  const reply = data => send({ type: 'response', command: frame.type, id: frame.id, success: true, data })
  if (frame.type === 'get_state') {
    if (lateNotify) { lateNotify = false; send({ type: 'extension_ui_request', id: 'notice', method: 'notify', message: 'background status' }) }
    reply(state); return
  }
  if (frame.type === 'get_available_models') { reply({ models: [{ provider: 'fixture', id: 'small', name: 'Fixture small' }] }); return }
  if (frame.type === 'abort') { reply({}); ended('aborted'); return }
  if (frame.type === 'steer') { reply({ disposition: 'queued' }); ended(`steered: ${frame.message}`); return }
  if (frame.type !== 'prompt') { reply({}); return }
  if (process.env.CHATCHAT_TEST_TRACE) appendFileSync(process.env.CHATCHAT_TEST_TRACE, JSON.stringify({ engine: 'pi', pid: process.pid, text: frame.message, images: frame.images, args,
    system: args.includes('--append-system-prompt') ? readFileSync(option('--append-system-prompt'), 'utf8') : '' }) + '\n')
  if (frame.message.includes('reject-once-input') && !rejectedOnce) { rejectedOnce = true; send({ type: 'response', command: frame.type, id: frame.id, success: false, error: 'No API key found for fixture' }); return }
  if (frame.message.includes('reject-input')) { send({ type: 'response', command: frame.type, id: frame.id, success: false, error: 'No API key found for fixture' }); return }
  count++; writeFileSync(file, String(count))
  lateNotify = frame.message.includes('late-notify-input')
  reply({ disposition: frame.message === 'handled' ? 'handled' : 'started' })
  if (frame.message === 'handled') return
  state.isStreaming = true
  send({ type: 'agent_start' })
  if (frame.message.includes('hold-input')) return
  if (frame.message.includes('release-gated-input')) {
    const deadline = Date.now() + 60000
    while (!existsSync(process.env.CHATCHAT_TEST_RELEASE)) {
      if (Date.now() > deadline) throw new Error('Fixture release was not supplied')
      await new Promise(resolve => setTimeout(resolve, 20))
    }
  }
  if (frame.message.includes('exit-input')) process.exit(17)
  if (frame.message.includes('retry-input')) {
    send({ type: 'agent_end' })
    send({ type: 'auto_retry_start', attempt: 1 })
    send({ type: 'auto_retry_end', success: true })
  }
  if (frame.message.includes('compact-input')) {
    send({ type: 'agent_settled' })
    state.isCompacting = true
    send({ type: 'auto_compaction_start' })
    await new Promise(resolve => setTimeout(resolve, 15))
    state.isCompacting = false
    send({ type: 'auto_compaction_end' })
  }
  let extra = ''
  if (frame.message.includes('bridge-input')) {
    const response = await fetch(servers.url, { method: 'POST', headers: { ...servers.headers, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 'call', method: 'tools/call', params: { name: 'message_bot', arguments: { bot: 'peer', text: 'from Pi' } } }) })
    const records = (await response.text()).split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)))
    extra = records.find(record => record.result)?.result?.content?.[0]?.text ?? ''
  }
  const instructions = args.includes('--append-system-prompt') ? readFileSync(option('--append-system-prompt'), 'utf8') : ''
  ended(`${count}: ${frame.message} | ${instructions} | ${extra}`)
}
