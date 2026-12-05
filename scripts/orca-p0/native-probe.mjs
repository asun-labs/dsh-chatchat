import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { setTimeout as delay } from 'node:timers/promises'

// Exercises the original Rust bridge over its real binary wire protocol and real PTY.
// It does not claim a desktop-independent persistent daemon: bridge EOF is tested separately.
export async function probeNativeBridge({ binary, workdir }) {
  const echoFile = path.join(workdir, 'sandbox-tmp', 'pty-echo.mjs')
  await writeFile(echoFile, `process.stdin.setEncoding('utf8')\nprocess.stdout.write('P0_READY ' + process.pid + '\\r\\n')\nprocess.stdin.on('data', text => { process.stdout.write('P0_ECHO:' + text); })\n`)
  const host = spawn(binary, ['--pty-bridge'], { cwd: workdir, env: process.env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  let buffer = Buffer.alloc(0)
  let stderr = ''
  let output = ''
  let id = 0
  let ptyPid
  const pending = new Map()
  const decoder = new StringDecoder('utf8')
  host.stderr.on('data', chunk => { stderr += chunk })
  host.stdout.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk])
    while (buffer.length >= 5) {
      const length = buffer.readUInt32BE(0)
      assert(length <= 16 * 1024 * 1024)
      if (buffer.length < length + 5) return
      const kind = buffer[4]
      const payload = buffer.subarray(5, length + 5)
      buffer = buffer.subarray(length + 5)
      if (kind === 0x81) {
        const row = JSON.parse(payload)
        const request = pending.get(row.id)
        if (request) {
          pending.delete(row.id)
          row.ok ? request.resolve(row.payload) : request.reject(new Error(row.error))
        }
      } else if (kind === 0x82) output += decoder.write(payload.subarray(8))
    }
  })
  const send = (kind, payload) => {
    const header = Buffer.alloc(5)
    header.writeUInt32BE(payload.length)
    header[4] = kind
    host.stdin.write(Buffer.concat([header, payload]))
  }
  const call = async fields => {
    const requestId = ++id
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(requestId); reject(new Error('Native bridge timeout: ' + fields.op + ': ' + stderr)) }, 5000)
      pending.set(requestId, { resolve: value => { clearTimeout(timer); resolve(value) }, reject: error => { clearTimeout(timer); reject(error) } })
      send(0x01, Buffer.from(JSON.stringify({ id: requestId, ...fields })))
    })
  }
  const waitFor = async predicate => {
    const start = Date.now()
    while (!predicate()) { assert(Date.now() - start < 5000, 'Native bridge condition timed out: ' + output + stderr); await delay(10) }
  }
  const isAlive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
  try {
    const hello = await call({ op: 'ping' })
    assert.equal(hello.protocol, 'pty-bridge-v1')
    const opened = await call({ op: 'spawn', ptyId: 1, file: process.execPath, args: [echoFile], cwd: workdir, env: Object.entries(process.env), cols: 80, rows: 24, activeProcessLimit: 8 })
    ptyPid = opened.pid
    assert(ptyPid > 0)
    await waitFor(() => output.includes('P0_READY'))
    const input = Buffer.from('中文🦭 p0-input\r')
    const payload = Buffer.alloc(4 + input.length)
    payload.writeUInt32BE(1)
    input.copy(payload, 4)
    send(0x02, payload)
    await waitFor(() => output.includes('P0_ECHO:中文🦭 p0-input'))
    await call({ op: 'resize', ptyId: 1, cols: 100, rows: 30 })
    const inspected = await call({ op: 'inspect', ptyId: 1 })
    assert.equal(inspected.alive, true)
    assert.equal(inspected.pid, ptyPid)
    // A PTY bridge is not the persistent controller: EOF must retire its owned children.
    host.stdin.end()
    const timeout = setTimeout(() => host.kill(), 6000)
    await once(host, 'exit')
    clearTimeout(timeout)
    await waitFor(() => !isAlive(ptyPid))
    return { protocol: hello.protocol, inputAndResize: 'passed', childAfterBridgeEof: 'terminated', detachedPersistence: 'not provided by this bridge' }
  } finally {
    if (host.exitCode === null) {
      host.stdin.end()
      const timer = setTimeout(() => host.kill(), 1000)
      await once(host, 'exit')
      clearTimeout(timer)
    }
    if (ptyPid && isAlive(ptyPid)) process.kill(ptyPid)
  }
}
