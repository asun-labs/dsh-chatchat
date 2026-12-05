import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const filename = fileURLToPath(import.meta.url)
const fixture = fileURLToPath(new URL('./fake-pi.mjs', import.meta.url))

export async function runProbes({ modules, report, workdir }) {
  const home = path.join(workdir, 'sandbox-home')
  const temporary = path.join(workdir, 'sandbox-tmp')
  await mkdir(home, { recursive: true })
  await mkdir(temporary, { recursive: true })
  const env = Object.fromEntries(['SystemRoot', 'WINDIR', 'ComSpec', 'PATH', 'PATHEXT'].filter(key => process.env[key]).map(key => [key, process.env[key]]))
  Object.assign(env, {
    HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData/Roaming'), LOCALAPPDATA: path.join(home, 'AppData/Local'),
    XDG_CONFIG_HOME: path.join(home, '.config'), XDG_DATA_HOME: path.join(home, '.local/share'),
    XDG_CACHE_HOME: path.join(home, '.cache'), TEMP: temporary, TMP: temporary, TMPDIR: temporary,
    DSH_HOME: path.join(home, '.dsh'), CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
    CODEX_HOME: path.join(home, '.codex'), PI_CODING_AGENT_DIR: path.join(home, '.pi'),
    ORCA_P0_WORKER: '1'
  })
  const child = spawn(process.execPath, [filename, '--worker'], { env, cwd: path.join(workdir, 'tools'), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  child.stdin.end(JSON.stringify({ modules, workdir }))
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', chunk => { stdout += chunk })
  child.stderr.on('data', chunk => { stderr += chunk })
  const timer = setTimeout(() => child.kill(), 90000)
  const [code] = await once(child, 'exit')
  clearTimeout(timer)
  for (const line of stdout.split('\n')) {
    if (!line.startsWith('ORCA_P0_CHECK ')) continue
    const check = JSON.parse(line.slice('ORCA_P0_CHECK '.length))
    report.checks.push(check)
    console.log(JSON.stringify(check))
  }
  if (stderr.trim()) report.probeDiagnostics = stderr.slice(-6000)
  assert.equal(code, 0, `Behavior probes failed. ${stderr.slice(-2500)}`)
}

async function worker({ modules, workdir }) {
  const requireTool = createRequire(path.join(workdir, 'tools/package.json'))
  const loaded = new Map()
  const load = async name => {
    assert(modules[name], `Build unavailable: ${name}`)
    if (!loaded.has(name)) {
      const namespace = await import(modules[name])
      loaded.set(name, { ...namespace.default, ...namespace })
    }
    return loaded.get(name)
  }
  let failed = 0
  async function check(name, operation) {
    const start = Date.now()
    try {
      const details = await operation()
      console.log('ORCA_P0_CHECK ' + JSON.stringify({ name, result: 'passed', ms: Date.now() - start, ...(details ? { details } : {}) }))
    } catch (error) {
      failed++
      console.log('ORCA_P0_CHECK ' + JSON.stringify({ name, result: 'failed', ms: Date.now() - start, error: error.stack ?? String(error) }))
    }
  }
  const waitFor = async predicate => {
    const start = Date.now()
    while (!predicate()) {
      assert(Date.now() - start < 2500, 'Timed out waiting for the expected event')
      await delay(5)
    }
  }

  await check('sandbox contains no live provider credentials', async () => {
    for (const key of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GITHUB_TOKEN', 'HTTPS_PROXY']) assert.equal(process.env[key], undefined)
    assert(process.env.HOME.startsWith(workdir))
  })
  const { runProcess, spawnProcess } = await load('process')
  const command = code => ({ program: process.execPath, args: ['-e', code], cwd: workdir, env: process.env })
  await check('process: arguments, unicode, stdout and stderr', async () => {
    const args = ['a b', '中文🦭', 'quote"x', 'tail\\']
    const result = await runProcess({ ...command('console.log(JSON.stringify(process.argv.slice(1))); console.error("fixture stderr")'), args: ['-e', 'console.log(JSON.stringify(process.argv.slice(1))); console.error("fixture stderr")', ...args] })
    assert.equal(result.code, 0)
    assert.deepEqual(JSON.parse(result.stdout), args)
    assert.match(result.stderr, /fixture stderr/)
  })
  await check('process: nonzero exit is a result; missing program is an error', async () => {
    assert.equal((await runProcess(command('process.exit(7)'))).code, 7)
    await assert.rejects(runProcess({ program: path.join(workdir, 'does-not-exist.exe') }))
  })
  await check('process: bounded output', async () => {
    const result = await runProcess({ ...command('process.stdout.write("x".repeat(50000))'), maxOutputBytes: 64 })
    assert.equal(result.stdout.length, 64)
    assert.equal(result.outputTruncated, true)
  })
  await check('process: timeout and cancellation terminate owned children', async () => {
    const result = await runProcess({ ...command('setInterval(()=>{},1000)'), timeoutMs: 120 })
    assert.equal(result.timedOut, true)
    const controller = new AbortController()
    const pending = runProcess({ ...command('setInterval(()=>{},1000)'), signal: controller.signal, timeoutMs: 3000 })
    setTimeout(() => controller.abort(), 120)
    const cancelled = await pending
    assert.equal(cancelled.timedOut, false)
    assert.notEqual(cancelled.code, 0)
  })
  await check('process: cancellation terminates an owned child and grandchild', async () => {
    const controller = new AbortController()
    let descendant
    const isAlive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
    const code = 'const {spawn}=require("node:child_process");const child=spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore",env:process.env});process.stderr.write("P0_DESCENDANT:"+child.pid+"\\n");setInterval(()=>{},1000)'
    try {
      const result = await runProcess({
        ...command(code), signal: controller.signal, terminationBarrier: true, detached: process.platform !== 'win32', timeoutMs: 4000,
        onStderr: bytes => {
          const matched = /P0_DESCENDANT:(\d+)/.exec(String(bytes))
          if (matched) { descendant = Number(matched[1]); controller.abort() }
        }
      })
      assert(descendant > 0)
      assert.equal(result.timedOut, false)
      await waitFor(() => !isAlive(descendant))
    } finally { if (descendant && isAlive(descendant)) process.kill(descendant) }
  })

  async function piHarness() {
    const { PiRpcTurns } = await load('pi-turns')
    const { JsonlRpcPeer } = await load('jsonl-peer')
    const events = []
    const errors = []
    const child = spawnProcess({ program: process.execPath, args: [fixture], cwd: workdir, env: process.env })
    let turns
    const peer = new JsonlRpcPeer(child.stdout, child.stdin, {
      onRecord: record => turns.receive(record), onClose: () => {}, onDiagnostic: message => errors.push(message)
    }, { requestTimeoutMs: 1500, maxLineBytes: 4096, maxQueuedWriteBytes: 8192 })
    turns = new PiRpcTurns({
      lane: { apply: values => events.push(...values), beginCommand: () => {}, forgetCommand: () => {} },
      generation: 'p0-' + child.pid,
      send: frame => peer.send(frame), request: (...args) => peer.request(...args),
      settled: () => {}, idle: () => {}, failed: error => errors.push(error.message)
    })
    const environment = await peer.request('fixture_environment')
    assert(environment.home.startsWith(workdir))
    assert.equal(environment.credentialPresent, false)
    return {
      turns, events, errors,
      submit: async id => {
        assert.deepEqual(await turns.submit(id, Date.now(), { type: 'prompt', message: id }), { state: 'admitted' })
        await waitFor(() => events.some(event => event.type === 'input.accepted' && event.clientMessageId === id))
      },
      emit: (values, state = {}, fragment = false) => peer.request('fixture_emit', { events: values, state, fragment }),
      close: async () => {
        turns.end(); peer.close(); child.stdin.end()
        const timer = setTimeout(() => child.kill(), 1000)
        if (child.exitCode === null) await once(child, 'exit')
        clearTimeout(timer)
      }
    }
  }
  const ends = harness => harness.events.filter(event => event.type === 'turn.end')
  await check('Pi: fake JSONL process, tool events and fragmented unicode', async () => {
    const h = await piHarness()
    try {
      await h.submit('你好\u2028第二行\u2029🦭')
      await h.emit([
        { type: 'tool_execution_start', toolCallId: 't1', toolName: 'read', args: { path: '文档.txt' } },
        { type: 'tool_execution_end', toolCallId: 't1', toolName: 'read', result: { content: [{ type: 'text', text: '结果🦭' }] } },
        { type: 'message_end', message: { role: 'assistant', content: '回答\u2028继续\u2029🦭' } },
        { type: 'agent_end' }
      ], {}, true)
      assert.equal(ends(h).length, 0)
      assert(h.events.some(event => JSON.stringify(event).includes('回答\u2028继续\u2029🦭')))
      assert(h.events.some(event => JSON.stringify(event).includes('t1')))
      await h.emit([{ type: 'agent_settled' }], { isStreaming: false })
      await waitFor(() => ends(h).length === 1)
      assert.equal(ends(h)[0].outcome, 'success')
      assert.deepEqual(h.errors, [])
      await h.submit('second round')
      await h.emit([{ type: 'agent_settled' }], { isStreaming: false })
      await waitFor(() => ends(h).length === 2)
    } finally { await h.close() }
  })
  await check('Pi: retry and compaction cannot finish the task early', async () => {
    const h = await piHarness()
    try {
      await h.submit('retry')
      await h.emit([{ type: 'agent_end' }, { type: 'auto_retry_start', attempt: 1, maxAttempts: 2, delayMs: 1, errorMessage: 'fixture retry' }, { type: 'auto_retry_end', success: true, attempt: 1 }])
      assert.equal(ends(h).length, 0)
      await h.emit([{ type: 'auto_compaction_start' }, { type: 'agent_settled' }], { isStreaming: false, isCompacting: true })
      assert.equal(ends(h).length, 0)
      await h.emit([{ type: 'auto_compaction_end', result: {} }, { type: 'agent_settled' }], { isCompacting: false })
      await waitFor(() => ends(h).length === 1)
      assert.equal(ends(h)[0].outcome, 'success')
    } finally { await h.close() }
  })
  await check('Pi: distinct sessions and cancellation outcome', async () => {
    const a = await piHarness()
    const b = await piHarness()
    try {
      await a.submit('Bot A'); await b.submit('Bot B')
      a.turns.stop()
      await a.emit([{ type: 'agent_settled' }], { isStreaming: false })
      await waitFor(() => ends(a).length === 1)
      assert.equal(ends(a)[0].outcome, 'cancellation')
      assert.equal(ends(b).length, 0)
      await b.emit([{ type: 'agent_settled' }], { isStreaming: false })
      await waitFor(() => ends(b).length === 1)
      assert.equal(ends(b)[0].outcome, 'success')
      assert.notEqual(ends(a)[0].at, undefined)
    } finally { await a.close(); await b.close() }
  })
  await check('Pi: native session launch, conflicting flags and approval limits', async () => {
    const { buildPiRpcLaunch } = await load('pi-launch')
    const options = { command: process.execPath, cwd: workdir, fullAccess: true, sessionFile: path.join(workdir, 'fixture.jsonl'), instructionsFile: path.join(workdir, 'role.md') }
    const launch = buildPiRpcLaunch(options)
    assert.deepEqual(launch.args.slice(0, 2), ['--mode', 'rpc'])
    assert(launch.args.includes(options.sessionFile))
    assert(launch.args.includes(options.instructionsFile))
    assert.throws(() => buildPiRpcLaunch({ ...options, fullAccess: false }), /full access/)
    assert.throws(() => buildPiRpcLaunch({ ...options, extraArgs: ['--no-session'] }), /conflicts/)
    assert.throws(() => buildPiRpcLaunch({ ...options, forkFile: 'other' }), /fork/)
  })

  await check('terminal: headless snapshot, alternate screen and query isolation', async () => {
    const { HeadlessEmulator } = await load('terminal-emulator')
    const replies = []
    const a = new HeadlessEmulator({ cols: 80, rows: 24, onQueryReply: reply => replies.push(reply) })
    const b = new HeadlessEmulator({ cols: 80, rows: 24 })
    try {
      await a.write('hello 中文\r\nsecond')
      const snapshot = a.getSnapshot()
      assert.equal(typeof snapshot.snapshotAnsi, 'string')
      await b.write(snapshot.snapshotAnsi)
      assert.deepEqual(b.getVisibleLines(), a.getVisibleLines())
      a.resize(100, 30)
      assert.deepEqual(a.getAppliedSize(), { cols: 100, rows: 30 })
      await a.write('\x1b[?1049hALT')
      assert.equal(a.isAlternateScreen, true)
      await a.write('\x1b[?1049l')
      assert.equal(a.isAlternateScreen, false)
      await a.write('\x1b[6n')
      assert.equal(replies.length, 0, 'Replayed queries must not produce live terminal input')
      await a.write('\x1b[6n', { forwardQueryReplies: true })
      assert(replies.length > 0)
    } finally { a.dispose(); b.dispose() }
  })

  const nativeBinary = path.join(workdir, 'native-target', 'debug', process.platform === 'win32' ? 'orca-terminal-host.exe' : 'orca-terminal-host')
  if (existsSync(nativeBinary)) {
    await check('terminal: native PTY unicode input, resize, inspect and bridge EOF', async () => {
      const { probeNativeBridge } = await import('./native-probe.mjs')
      return probeNativeBridge({ binary: nativeBinary, workdir })
    })
  } else {
    console.log('ORCA_P0_CHECK ' + JSON.stringify({ name: 'terminal: native bridge', result: 'not run', reason: 'Build native/orca-terminal-host first' }))
  }

  await check('remote: independent E2EE token auth and RPC over loopback websocket', async () => {
    const { WebSocketServer } = requireTool('ws')
    const { NODE_PAIRED_E2EE_PRIMITIVES: primitives } = await load('remote-primitives')
    const { createPairedE2EELegacyChannel } = await load('remote-handshake')
    const { openRemoteRuntimePassthroughSocket } = await load('remote-socket')
    const { pairedRuntimeConnectionFromOffer } = await load('remote-connection')
    const host = primitives.generateKeyPair()
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    await once(server, 'listening')
    const received = []
    const token = 'disposable-fixture-token'
    server.on('connection', ws => {
      let channel
      let authenticated = false
      ws.on('message', data => {
        if (!channel) {
          const hello = JSON.parse(data.toString())
          assert.equal(hello.type, 'e2ee_hello')
          channel = createPairedE2EELegacyChannel(primitives, primitives.deriveSharedKey(host.secretKey, primitives.publicKeyFromBase64(hello.publicKeyB64)))
          ws.send(JSON.stringify({ type: 'e2ee_ready' }))
          return
        }
        const plaintext = channel.openText(data.toString())
        assert.notEqual(plaintext, null)
        const frame = JSON.parse(plaintext)
        if (!authenticated) {
          authenticated = frame.deviceToken === token
          ws.send(channel.sealText(JSON.stringify(authenticated ? { type: 'e2ee_authenticated' } : { type: 'e2ee_error', error: { code: 'unauthorized' } })))
        } else {
          received.push(frame)
          ws.send(channel.sealText(JSON.stringify({ id: frame.id, ok: true, result: 'fixture reply' })))
        }
      })
    })
    const connection = pairedRuntimeConnectionFromOffer({ endpoint: `ws://127.0.0.1:${server.address().port}`, publicKeyB64: primitives.publicKeyToBase64(host.publicKey), deviceToken: token, pairedDeviceId: 'fixture-device' })
    let socket
    try {
      const replies = []
      socket = await openRemoteRuntimePassthroughSocket(connection, [], { onText: value => replies.push(JSON.parse(value)), onBinary: () => {}, onClose: () => {} }, { timeoutMs: 1000 })
      assert(socket.send(JSON.stringify({ id: 'one', method: 'fixture.read' })))
      await waitFor(() => replies.length === 1)
      assert.equal(replies[0].result, 'fixture reply')
      assert.equal(received[0].method, 'fixture.read')
      socket.close()
      assert.equal(socket.send('{}'), false)
      await assert.rejects(openRemoteRuntimePassthroughSocket({ ...connection, credential: { kind: 'token', deviceToken: 'wrong' } }, [], { onText: () => {}, onBinary: () => {}, onClose: () => {} }, { timeoutMs: 1000 }), error => error.code === 'unauthorized')
    } finally {
      socket?.close()
      for (const client of server.clients) client.terminate()
      await new Promise(resolve => server.close(resolve))
    }
  })
  process.exitCode = failed ? 1 : 0
}

if (process.argv.includes('--worker')) {
  assert.equal(process.env.ORCA_P0_WORKER, '1')
  let input = ''
  for await (const chunk of process.stdin) input += chunk
  await worker(JSON.parse(input))
}
