import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright'

const pluginRoot = resolve(process.env.CHATCHAT_TEST_PLUGIN_ROOT ?? resolve(import.meta.dirname, '../..'))
const manifest = JSON.parse(readFileSync(join(pluginRoot, 'package.json'), 'utf8'))
const { startTeamService, connectTeamService, verifyTeamBackup } = await import(pathToFileURL(resolve(pluginRoot, manifest.exports['./service'])).href)
const { stopRuntime } = await import(pathToFileURL(join(pluginRoot, 'lib/core/dist/runtime/client.js')).href)
const { connectRemote } = await import(pathToFileURL(join(pluginRoot, 'lib/core/dist/remote.cjs')).href)
const { createSyncClient } = await import(pathToFileURL(join(pluginRoot, 'lib/core/dist/client/index.js')).href)
const { createFileTransferClient } = await import(pathToFileURL(join(pluginRoot, 'lib/core/dist/client/index.js')).href)
const { pidAlive } = await import(pathToFileURL(join(pluginRoot, 'lib/core/dist/home-lock.js')).href)

const root = process.env.CHATCHAT_TEST_TEAM_HOME
assert(root && resolve(root) === resolve(process.env.HOME), 'This fixture requires its own explicit isolated HOME')
assert(process.env.CHATCHAT_TEST_INSTALLATION_ANCHOR, 'An explicit native DSH installation anchor is required')
const profileDirectory = join(root, 'profile'), teamHome = join(root, 'data', 'dsh-chatchat')
mkdirSync(join(profileDirectory, 'node_modules'), { recursive: true })
symlinkSync(pluginRoot, join(profileDirectory, 'node_modules', 'dsh-chatchat'), 'junction')
writeFileSync(join(profileDirectory, 'package.json'), JSON.stringify({ private: true, type: 'module', dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-chatchat'] } }, dependencies: { 'dsh-chatchat': `file:${pluginRoot}` } }))
const fixture = join(profileDirectory, 'fixture.mjs'), release = join(root, 'release'), trace = join(root, 'trace.jsonl')
const drainRound = join(root, 'drain-round'), drainRelease = join(root, 'drain-release')
const jobRelease = join(root, 'job-release'), terminalRelease = join(root, 'terminal-release'), jobReady = join(root, 'job-ready.json')
const producer = join(root, 'job-producer.cjs')
writeFileSync(producer, `const fs = require('node:fs'); fs.writeFileSync(${JSON.stringify(jobReady)}, JSON.stringify({ pid: process.pid })); const deadline = Date.now() + 60000; const poll = setInterval(() => { if (fs.existsSync(${JSON.stringify(jobRelease)})) { clearInterval(poll); console.log('NATIVE_JOB_OUTPUT') } else if (Date.now() > deadline) process.exit(2) }, 20)`)

writeFileSync(fixture, `
  import { appendFileSync, existsSync, readFileSync } from 'node:fs'
  import { setTimeout as delay } from 'node:timers/promises'
  import { LlmAdapter, ToolCallId } from '@deepseek-ai/dsh-llm'
  const teamHome = ${JSON.stringify(teamHome)}, release = ${JSON.stringify(release)}, trace = ${JSON.stringify(trace)}
  const drainRound = ${JSON.stringify(drainRound)}, drainRelease = ${JSON.stringify(drainRelease)}
  const jobRelease = ${JSON.stringify(jobRelease)}, terminalRelease = ${JSON.stringify(terminalRelease)}, producer = ${JSON.stringify(producer)}
  let hostContext
  const launched = new Set()
  const model = (provider, id) => ({ provider, id, name: id, inputModalities: ${JSON.stringify(process.env.CHATCHAT_TEST_MOBILE_CLIENT ? ['text', 'image'] : ['text'])}, context: { contextWindow: 100000 } })
  class Backend extends LlmAdapter {
    async listModels(provider) { return [model(provider, 'default')] }
    async resolveModel(provider, id) { return model(provider, id) }
    async *stream(options) {
      const state = JSON.parse(readFileSync(teamHome + '/state.json', 'utf8'))
      let bot = state.bots[options.sessionId], group
      for (const room of Object.values(state.rooms)) for (const [id, session] of Object.entries(room.sessions ?? {})) if (session === options.sessionId) { bot = state.bots[id]; group = room }
      if (!bot) throw new Error('Fixture cannot identify native Bot session ' + options.sessionId)
      const input = JSON.stringify(options.messages)
      let text = 'Hello from ' + bot.name, slowText = false
      if (bot.name === 'Mobile') {
        const marker = ['NATIVE_MOBILE_TEXT_SEND', 'NATIVE_MOBILE_QUESTION', 'NATIVE_MOBILE_VIEW', 'NATIVE_MOBILE_DISMISS', 'NATIVE_MOBILE_APPROVAL']
          .find(value => input.includes(value) && !launched.has(bot.id + ':' + value))
        if (marker) {
          launched.add(bot.id + ':' + marker)
          if (marker === 'NATIVE_MOBILE_TEXT_SEND') slowText = true
          else if (marker === 'NATIVE_MOBILE_APPROVAL') {
            // 先让 running/live 通知被手机消费，再单独验证审批打开通知。
            await delay(1500, undefined, { signal: options.signal })
            // 在模型仍运行时直接请求真实 Native 审批，不附带额外 save/status/tool 事件。
            const outcome = await hostContext.get('approval').request({ agent: hostContext.get('agents').get(options.sessionId), toolName: 'fixture_mobile_check', reason: 'Native mobile approval fixture', signal: options.signal })
            if (outcome !== 'allowed-once') throw new Error('Native mobile approval was not granted')
            text = 'NATIVE_MOBILE_APPROVAL_ALLOWED'
          } else {
            const name = marker === 'NATIVE_MOBILE_VIEW' ? 'show_view' : 'ask_user'
            if (!options.tools?.some(tool => tool.name === name)) throw new Error('Native mobile fixture cannot reach scoped tool ' + name)
            const args = name === 'show_view'
              ? { title: 'Native mobile review', view: { type: 'confirm', id: 'confirm-mobile', confirmLabel: 'Continue', cancelLabel: 'Cancel' } }
              : { question: marker === 'NATIVE_MOBILE_DISMISS' ? 'Close this Native mobile question?' : 'Continue Native mobile work?', options: [{ label: 'Continue' }, { label: 'Cancel' }], allowCustom: true }
            const callId = ToolCallId('native-mobile-' + marker.toLowerCase()), argumentsJson = JSON.stringify(args)
            // 沿用 Native agent-loop 的真实工具流帧，由已装配执行器创建 pending 卡片。
            yield { type: 'block-start', index: 0, blockType: 'tool-call' }
            yield { type: 'tool-call-delta', index: 0, id: callId, name, argumentsDelta: argumentsJson }
            yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: callId, name, arguments: argumentsJson } }
            yield { type: 'finish', reason: { kind: 'tool-calls' } }
            return
          }
        }
      } else if (bot.name === 'Resources') {
        if (!launched.has(bot.id)) {
          launched.add(bot.id)
          const agent = hostContext.get('agents').get(options.sessionId)
          const terminal = await hostContext.get('terminalController').create(agent, { id: 'native-resource-terminal', cols: 80, rows: 24 }, options.signal)
          const jobId = hostContext.get('jobs').start({ kind: 'fixture', label: 'Native resource fixture', owner: agent.id, run(job) {
            const child = hostContext.get('subprocess').spawn({ argv: [process.execPath, producer], cwd: ${JSON.stringify(root)}, stdio: { stdin: 'ignore', stdout: { maxBytes: 4096 }, stderr: { maxBytes: 4096 } }, graceMs: 1000, env: { ELECTRON_RUN_AS_NODE: '1' } })
            const done = (async () => {
              const outcome = await child.done
              if (!await child.waitForExit()) throw new Error('Native producer range remained alive')
              job.append(child.collected.stdout.readFrom(0).text, { channel: 'stdout' })
              appendFileSync(trace, JSON.stringify({ jobProducerReleased: true }) + '\\n')
              return { status: outcome.exitCode === 0 ? 'completed' : 'failed', result: 'NATIVE_JOB_RESULT' }
            })().catch(error => ({ status: 'failed', detail: String(error) }))
            return { done, cancel() { appendFileSync(trace, JSON.stringify({ jobUnexpectedCancellation: true }) + '\\n'); child.terminate() } }
          } })
          if (typeof jobId !== 'string') throw new Error('Native Job start lost its synchronous API')
          appendFileSync(trace, JSON.stringify({ nativeResources: true, jobId, terminalId: terminal.id }) + '\\n')
          void (async () => {
            const deadline = Date.now() + 60000
            while (!existsSync(terminalRelease)) { if (Date.now() > deadline) throw new Error('Terminal release timed out'); await delay(20) }
            await hostContext.get('terminalController').close(agent, terminal.id)
            appendFileSync(trace, JSON.stringify({ nativeTerminalClosed: true }) + '\\n')
          })().catch(error => appendFileSync(trace, JSON.stringify({ terminalReleaseError: String(error) }) + '\\n'))
          text = 'NATIVE_RESOURCES_READY'
        } else {
          appendFileSync(trace, JSON.stringify({ nativeJobNoticeDelivered: input.includes('NATIVE_JOB_OUTPUT') }) + '\\n')
          text = 'NATIVE_RESOURCE_NOTICE_ACK'
        }
      } else if (bot.name === 'Timer' && input.includes('NATIVE_TIMER_DUE')) {
        appendFileSync(trace, JSON.stringify({ timerDuringDrain: hostContext.get('chatchatHandover').status().phase === 'draining' }) + '\\n')
        text = 'NATIVE_TIMER_DONE'
      } else if (group && existsSync(drainRound)) {
        if (bot.name === 'Member') {
          appendFileSync(trace, JSON.stringify({ drainMemberStarted: true }) + '\\n')
          const deadline = Date.now() + 30000
          while (!existsSync(drainRelease)) { if (Date.now() > deadline) throw new Error('Drain fixture release timed out'); await delay(20, undefined, { signal: options.signal }) }
          const outcome = await hostContext.get('approval').request({ agent: hostContext.get('agents').get(options.sessionId), toolName: 'fixture_check', reason: 'Native drain approval fixture', signal: options.signal })
          if (outcome !== 'allowed-once') throw new Error('Drain approval fixture was not granted')
          text = '@Admin NATIVE_DRAIN_MEMBER_RESULT'
        } else text = input.includes('NATIVE_DRAIN_MEMBER_RESULT') ? 'NATIVE_DRAIN_ADMIN_SUMMARY' : '@Member finish NATIVE_DRAIN_BEGIN and report the result.'
      } else if (group && bot.name === 'Member' && input.includes('NATIVE_TEAM_BEGIN')) {
        appendFileSync(trace, JSON.stringify({ memberStarted: true, sessionId: options.sessionId, pid: process.pid }) + '\\n')
        const deadline = Date.now() + 30000
        while (!existsSync(release)) { if (Date.now() > deadline) throw new Error('Fixture release timed out'); await delay(20, undefined, { signal: options.signal }) }
        text = '@Admin NATIVE_TEAM_MEMBER_RESULT'
      } else if (group && bot.name === 'Admin' && input.includes('NATIVE_TEAM_MEMBER_RESULT')) text = 'NATIVE_TEAM_ADMIN_SUMMARY'
      else if (group && bot.name === 'Admin' && input.includes('NATIVE_TEAM_BEGIN')) text = '@Member finish NATIVE_TEAM_BEGIN and report the result.'
      yield { type: 'block-start', index: 0, blockType: 'text' }
      if (slowText) {
        yield { type: 'text-delta', index: 0, text: 'Hello' }
        await delay(800, undefined, { signal: options.signal })
        yield { type: 'text-delta', index: 0, text: text.slice(5) }
        await delay(800, undefined, { signal: options.signal })
      } else yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  export const name = 'native-team-fixture'
  export const inject = ['llm']
  export function apply(ctx) {
    hostContext = ctx
    ctx.on('session/event', (_session, event) => {
      if (event.type === 'job/settled' && event.data.kind === 'fixture') appendFileSync(trace, JSON.stringify({ nativeJobSettled: event.data.status === 'completed', nativeJobProducerReported: event.data.producerReported }) + '\\n')
      if (event.type === 'user/message') for (const part of event.data.content ?? []) if (part.type === 'file') appendFileSync(trace, JSON.stringify({ nativeUploadedFileDelivered: true, nativeUploadedFileId: part.attachment.attachmentId }) + '\\n')
    })
    ctx.llm.registerAdapter(['fixture-team'], new Backend())
  }
`)
writeFileSync(join(profileDirectory, 'cordis.patch.yml'), `- insert:\n    - id: native-team-fixture\n      name: ${JSON.stringify(fixture.replaceAll('\\', '/'))}\n- id: seal-harness-seal-dot\n  config:\n    integrated: false\n    memory: false\n    localAgentRuntime: worker\n`)
const options = { profileDirectory, teamHome, installationAnchor: process.env.CHATCHAT_TEST_INSTALLATION_ANCHOR, dshHome: join(root, 'data'), runtimeHome: join(root, 'runtime') }
const until = async (check, label) => { const deadline = Date.now() + 30000; while (Date.now() < deadline) { if (await check()) return; await delay(50) } assert.fail(label) }
let client, handoverClient, browser, hostPid, room, generation, remoteClient, remoteDrainClient, pairingGrant
let nativeMobile
const syncFor = remote => createSyncClient({ request: async (method, body) => {
  const result = await remote.request(method, body)
  assert(result.ok, JSON.stringify(result.error))
  return result.value
} })
const filesFor = remote => createFileTransferClient({ request: async (method, body) => {
  const result = await remote.request(method, body)
  assert(result.ok, JSON.stringify(result.error))
  return result.value
} })
try {
  client = await startTeamService(options)
  hostPid = client.hello.pid; generation = client.hello.generation
  let connection = await client.request('team.connect')
  browser = await chromium.launch({ headless: true, executablePath: process.env.SEAL_TEST_CHROMIUM })
  let page = await browser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(String(error)))
  await page.goto(connection.url)
  // This is a fresh native Web profile, so acknowledge its informational preview
  // notice through the SDK's own UI before exercising the Bot surface below it.
  const previewNotice = page.getByRole('dialog', { name: /^(Preview Notice|预览版说明)$/ })
  await previewNotice.getByRole('button', { name: /^(Continue|继续)$/ }).click()
  await previewNotice.waitFor({ state: 'hidden' })
  const api = async (endpoint, payload) => {
    const response = await page.request.post(new URL('api/bot', connection.url).href, { data: { endpoint, payload } })
    const result = await response.json()
    assert(result.ok, JSON.stringify(result.error))
    return result.value
  }
  const initialRemote = await api('remote-state', {})
  assert.equal(initialRemote.running, false)
  assert.deepEqual(initialRemote.devices, [])
  await api('remote-start', { host: '127.0.0.1', port: 0 })
  pairingGrant = await api('remote-create-device', { name: 'Native fixture phone' })
  remoteClient = await connectRemote(pairingGrant)
  assert.equal((await remoteClient.request('runtime-status', {})).ok, true)
  assert.equal((await remoteClient.request('remote-state', {})).error.code, 'bot/refused')
  const firstSync = await syncFor(remoteClient).snapshot()
  assert.equal(firstSync.execution.kind, 'host')
  assert(firstSync.state.bots.length > 0)
  remoteClient.disconnect(); remoteClient = undefined
  await api('remote-stop', {})
  assert.equal((await api('remote-state', {})).devices.length, 1)
  const admin = await api('create-bot', { name: 'Admin', instructions: 'You are Admin.', model: 'fixture-team/default' })
  const member = await api('create-bot', { name: 'Member', instructions: 'You are Member.', model: 'fixture-team/default' })
  room = await api('create-room', { name: 'Team service group', members: [admin.id, member.id], admin: admin.id })
  await api('update-room', { id: room.id, mode: 'admin' })
  await api('send', { sessionId: room.id, text: 'NATIVE_TEAM_BEGIN' })
  await until(() => existsSync(trace), 'Native group member never started')
  assert.equal(JSON.parse(readFileSync(trace, 'utf8').split('\n')[0]).pid, hostPid)
  await browser?.close(); browser = undefined
  client.disconnect(); client = undefined
  assert(pidAlive(hostPid), 'The complete native team Host must survive browser exit')
  writeFileSync(release, 'finish')
  await until(() => JSON.parse(readFileSync(join(teamHome, 'state.json'), 'utf8')).rooms[room.id].log.some(line => line.text?.includes('NATIVE_TEAM_ADMIN_SUMMARY')), 'The administrator did not finish the group while all UI clients were absent')
  client = await connectTeamService(options)
  assert.equal(client.hello.pid, hostPid)
  assert.equal(client.hello.generation, generation)
  connection = await client.request('team.connect')
  browser = await chromium.launch({ headless: true, executablePath: process.env.SEAL_TEST_CHROMIUM })
  page = await browser.newPage()
  page.on('pageerror', error => errors.push(String(error)))
  await page.goto(connection.url)
  const launcher = page.getByRole('button', { name: 'ChatChat', exact: true })
  if (await launcher.count()) await launcher.click()
  await page.getByRole('button', { name: 'Team service group', exact: true }).click({ timeout: 20000 })
  await page.getByText('NATIVE_TEAM_ADMIN_SUMMARY', { exact: false }).first().waitFor({ timeout: 15000 })
  await page.getByRole('button', { name: /听写|Dictat/ }).waitFor()
  await page.getByRole('button', { name: /^(View conversation details|查看对话详情)$/ }).click()
  await page.getByRole('tab', { name: /^(Trajectory|轨迹)$/, exact: true }).click()
  await page.getByRole('toolbar', { name: /轨迹工具栏|Trajectory/ }).waitFor()
  const panel = page.locator('.bt-panel'), trajectory = page.locator('.bt-native-trajectory')
  const docked = await panel.boundingBox()
  await trajectory.evaluate(node => { window.nativeTrajectorySeat = node })
  await page.getByRole('button', { name: /^(Expand panel|全屏放大面板)$/ }).click()
  await page.waitForFunction(() => Math.abs(document.querySelector('.bt-panel').getBoundingClientRect().width - innerWidth) < 1)
  assert.equal(await trajectory.evaluate(node => node === window.nativeTrajectorySeat), true)
  await page.getByRole('button', { name: /^(Restore panel|还原面板)$/ }).click()
  await page.waitForFunction(width => Math.abs(document.querySelector('.bt-panel').getBoundingClientRect().width - width) < 1, docked.width)
  await page.getByRole('button', { name: /^(Close details|关闭详情)$/ }).click()
  await page.locator('.bt-panel').waitFor({ state: 'detached' })
  await page.getByRole('button', { name: /听写|Dictat/ }).waitFor()
  const state = JSON.parse(readFileSync(join(teamHome, 'state.json'), 'utf8'))
  assert.equal(state.rooms[room.id].log.filter(line => line.text?.includes('NATIVE_TEAM_MEMBER_RESULT')).length, 1)
  assert.equal(state.rooms[room.id].log.filter(line => line.text?.includes('NATIVE_TEAM_ADMIN_SUMMARY')).length, 1)
  assert.deepEqual(errors, [])
  const resumedListener = await api('remote-start', { host: '127.0.0.1', port: 0 })
  remoteClient = await connectRemote({ ...pairingGrant, endpoint: `ws://127.0.0.1:${resumedListener.address.port}/chatchat` })
  const offlineChanges = await syncFor(remoteClient).events(firstSync.cursor)
  assert.equal(offlineChanges.reset, undefined)
  assert(offlineChanges.events.some(item => item.event.event === 'revision'))
  const groupSync = await syncFor(remoteClient).snapshot()
  assert.equal(groupSync.state.rooms.find(entry => entry.id === room.id).preview, 'Admin：NATIVE_TEAM_ADMIN_SUMMARY')
  if (process.env.CHATCHAT_TEST_MOBILE_CLIENT) {
    assert(isAbsolute(process.env.CHATCHAT_TEST_MOBILE_CLIENT))
    const before = readFileSync(join(teamHome, 'state.json'), 'utf8')
    const core = JSON.parse(readFileSync(join(pluginRoot, 'lib/core/package.json'), 'utf8'))
    const facts = ({ id, name, avatar, sessionId, ownParts, members, preview }) => ({ id, name, avatar, sessionId, ownParts, members, preview })
    const packet = { protocol: 1, offer: { ...pairingGrant, endpoint: `ws://127.0.0.1:${resumedListener.address.port}/chatchat` }, expected: {
      pluginVersion: manifest.version, coreVersion: core.version, execution: groupSync.execution,
      mainBotIds: groupSync.state.mainBotIds,
      bots: groupSync.state.bots.filter(bot => [admin.id, member.id].includes(bot.id)).map(facts),
      room: facts(groupSync.state.rooms.find(entry => entry.id === room.id)),
      history: await api('chat', { botId: room.id }),
    } }
    const runMobile = packet => {
      const probe = spawnSync(process.execPath, [process.env.CHATCHAT_TEST_MOBILE_CLIENT], { env: process.env,
        input: JSON.stringify(packet), encoding: 'utf8', windowsHide: true, timeout: 40000, maxBuffer: 128 * 1024 })
      assert(!probe.error && probe.status === 0, 'The external Native mobile controller check failed; inspect the private fixture evidence')
      let answer
      try { answer = JSON.parse(probe.stdout) } catch { assert.fail('The external mobile check returned invalid evidence') }
      assert.equal(answer.protocol, 1)
      assert.equal(answer.nativeMobileController, true)
      assert.equal(answer.nativeMobileHistory, true)
      assert.equal(answer.pluginVersion, manifest.version)
      assert.equal(answer.coreVersion, core.version)
      return answer
    }
    const answer = runMobile(packet)
    assert.equal(readFileSync(join(teamHome, 'state.json'), 'utf8'), before, 'The mobile roster probe must not change the Native team')
    const phoneImage = await page.evaluate(() => { const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1; return canvas.toDataURL('image/png').split(',')[1] })
    const phone = await api('create-bot', { name: 'Mobile', model: 'fixture-team/default', avatar: { image: `data:image/png;base64,${phoneImage}` } })
    const fileRoom = await api('create-room', { name: 'Mobile file group', members: [phone.id, member.id], admin: phone.id })
    const phoneState = await api('state', {})
    const beforeSend = JSON.parse(readFileSync(join(teamHome, 'state.json'), 'utf8'))
    // 独立 Core 终端由外层 watchdog 父级统一收束，不能只依赖本进程 finally。
    writeFileSync(join(root, 'terminal-probe-requested'), 'standalone-core-terminal-v1\n')
    const sent = runMobile({ ...packet, action: 'send', expected: { ...packet.expected,
      phoneBot: facts(phoneState.bots.find(bot => bot.id === phone.id)),
      mobileCards: true,
      mobileStreams: true,
      mobileFiles: true,
      mobileTerminal: true,
      terminalMarker: `NATIVE_MOBILE_PTY_${randomUUID().replaceAll('-', '')}`,
      terminalPlatform: process.platform,
      fileRoom: facts(phoneState.rooms.find(entry => entry.id === fileRoom.id)),
      phoneImage,
    } })
    assert.equal(sent.nativeMobileSend, true)
    assert.equal(sent.nativeMobileCards, true)
    assert.equal(sent.nativeMobileStreams, true)
    assert.equal(sent.nativeMobileFiles, true)
    assert.equal(sent.nativeMobileTerminal, true)
    assert.deepEqual(JSON.parse(readFileSync(join(teamHome, 'state.json'), 'utf8')).rooms[room.id], beforeSend.rooms[room.id], 'The mobile own-chat send must not change the original Native group')
    nativeMobile = { ...answer, nativeTeamUnchanged: true, nativeMobileSend: true, nativeMobileCards: true, nativeMobileStreams: true, nativeMobileFiles: true, nativeMobileTerminal: true, nativeGroupUnchangedDuringMobileSend: true }
  }
  const fileBot = await api('create-bot', { name: 'Files', model: 'fixture-team/default' })
  const fileClient = filesFor(remoteClient), fileBytes = Buffer.from('Remote Native file🦭'.repeat(40000))
  const uploadedFile = await fileClient.upload({ sessionId: fileBot.id, name: 'C:\\client\\资料.txt', bytes: fileBytes.length, source: fileBytes })
  assert.equal(uploadedFile.file.name, '资料.txt')
  assert.deepEqual(Buffer.concat(await Array.fromAsync(fileClient.download({ attachment: uploadedFile.file }))), fileBytes)
  await assert.rejects(Array.fromAsync(fileClient.download({ attachment: { ...uploadedFile.file, name: '../secret' } })))
  const filePart = { type: 'file', receiptId: uploadedFile.receiptId }
  assert.equal((await remoteClient.request('send', { sessionId: member.id, content: [filePart] })).ok, false)
  assert.equal((await remoteClient.request('send', { sessionId: fileBot.id, content: [{ type: 'text', text: 'Read the uploaded Native file.' }, filePart] })).ok, true)
  await until(() => readFileSync(trace, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)).some(row => row.nativeUploadedFileId === uploadedFile.file.attachmentId), 'The native Session never committed its uploaded attachment')
  const pngBase64 = await page.evaluate(() => { const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1; return canvas.toDataURL('image/png').split(',')[1] })
  const png = Buffer.from(pngBase64, 'base64')
  const uploadedImage = await fileClient.upload({ sessionId: fileBot.id, kind: 'image', mediaType: 'image/png', name: 'pixel.png', bytes: png.length, source: png })
  assert.equal(uploadedImage.image.width, 1)
  assert.equal(uploadedImage.image.height, 1)
  const imageBytes = Buffer.concat(await Array.fromAsync(fileClient.download({ kind: 'image', attachment: uploadedImage.image })))
  assert.equal(imageBytes.length, uploadedImage.image.bytes)
  remoteClient.disconnect(); remoteClient = undefined
  await api('remote-stop', {})

  const resourceBot = await api('create-bot', { name: 'Resources', model: 'fixture-team/default' })
  await api('send', { sessionId: resourceBot.id, text: 'NATIVE_RESOURCES_START' })
  await until(() => existsSync(jobReady), 'The native Job producer did not start')
  const jobPid = JSON.parse(readFileSync(jobReady, 'utf8')).pid
  assert(pidAlive(jobPid))
  const timer = await api('create-bot', { name: 'Timer', model: 'fixture-team/default' })
  await api('schedule-create', { target: timer.id, title: 'Drain timer', prompt: 'NATIVE_TIMER_DUE', when: { kind: 'at', at: new Date(Date.now() + 5000).toISOString() } })
  writeFileSync(drainRound, 'second round')
  await api('send', { sessionId: room.id, text: 'NATIVE_DRAIN_BEGIN' })
  const traceHas = key => readFileSync(trace, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)).some(row => row[key])
  await until(() => traceHas('drainMemberStarted'), 'The second group round did not start')
  await api('remote-start', { host: '127.0.0.1', port: 0 })
  const drainGrant = await api('remote-create-device', { name: 'Revoked during drain' })
  remoteDrainClient = await connectRemote(drainGrant)
  assert.equal((await remoteDrainClient.request('file-upload-open', { protocol: 1, kind: 'file', sessionId: fileBot.id, bytes: 99 })).ok, true)
  const firstDrain = await client.request('team.drain')
  assert(firstDrain.resources.some(value => value.kind === 'file-upload'))
  await api('remote-revoke-device', { deviceId: drainGrant.deviceId })
  await assert.rejects(remoteDrainClient.request('runtime-status', {}))
  remoteDrainClient.disconnect(); remoteDrainClient = undefined
  await api('remote-stop', {})
  assert.equal(firstDrain.phase, 'draining')
  assert(firstDrain.resources.some(item => item.kind === 'job' && item.sessionId === resourceBot.id))
  assert(firstDrain.resources.some(item => item.kind === 'terminal' && item.id === 'native-resource-terminal'))
  const rejectedBot = await (await page.request.post(new URL('api/bot', connection.url).href, { data: { endpoint: 'create-bot', payload: { name: 'Must not start', model: 'fixture-team/default' } } })).json()
  assert.equal(rejectedBot.ok, false)
  assert.equal(rejectedBot.error.code, 'bot/draining')
  const rejectedPrompt = await (await page.request.post(new URL('api/session/prompt', connection.url).href, { data: {
    type: 'client-request', rpcId: 'native-drain-prompt', method: 'session/prompt',
    payload: { args: { request: { requestId: 'must-not-start', sessionId: admin.id, mode: 'queue', content: [{ type: 'text', text: 'MUST_NOT_EXECUTE' }] } } },
  } })).json()
  assert.equal(rejectedPrompt.result.ok, false)
  assert.match(rejectedPrompt.result.error.message, /draining/)
  const rejectedCreate = await (await page.request.post(new URL('api/session/create', connection.url).href, { data: {
    type: 'client-request', rpcId: 'native-drain-create', method: 'session/create', payload: { args: { request: {} } },
  } })).json()
  assert.equal(rejectedCreate.result.ok, false)
  assert.match(rejectedCreate.result.error.message, /draining/)
  await client.request('team.resume', { drainId: firstDrain.id })
  const draining = await client.request('team.drain')
  assert.notEqual(draining.id, firstDrain.id)
  await assert.rejects(client.request('team.handover', { drainId: firstDrain.id }), /no longer pending/)
  handoverClient = await connectTeamService(options)
  const transfer = handoverClient.request('team.handover', { drainId: draining.id })
  void transfer.catch(() => {})
  await until(() => traceHas('timerDuringDrain'), 'An existing native schedule did not fire during drain')
  writeFileSync(drainRelease, 'ask approval')
  let approval
  await until(async () => {
    approval = (await api('state', {})).work.approvals.find(entry => entry.reason === 'Native drain approval fixture')
    return approval !== undefined
  }, 'Native approval was not exposed during drain')
  assert.equal(pidAlive(hostPid), true, 'The Host must remain alive while waiting for approval')
  await api('approval-answer', { id: approval.id, choice: 'allow' })
  await until(() => JSON.parse(readFileSync(join(teamHome, 'state.json'), 'utf8')).rooms[room.id].log.some(line => line.text?.includes('NATIVE_DRAIN_ADMIN_SUMMARY')), 'The group did not finish while the native Job remained live')
  await browser?.close(); browser = undefined
  assert(pidAlive(jobPid), 'No UI and idle Agents must not release a running native Job')
  await client.request('team.resume', { drainId: draining.id })
  await assert.rejects(transfer, /cancelled/)
  assert(pidAlive(jobPid), 'Cancelling handover must preserve the original native producer')
  assert.equal(traceHas('jobUnexpectedCancellation'), false)
  const resourceDrain = await client.request('team.drain')
  const resourceTransfer = handoverClient.request('team.handover', { drainId: resourceDrain.id })
  void resourceTransfer.catch(() => {})
  writeFileSync(jobRelease, 'finish without cancelling')
  await until(() => traceHas('jobProducerReleased'), 'The native producer did not release its process range')
  await until(() => !pidAlive(jobPid), 'The native Job process did not exit normally')
  await until(() => traceHas('nativeJobSettled'), 'The native Job did not commit successful settlement')
  await until(() => traceHas('nativeJobNoticeDelivered'), 'The native Job output was not delivered back to its idle Agent')
  await delay(200)
  assert(pidAlive(hostPid), 'A remaining native terminal must block release after the Job completes')
  writeFileSync(terminalRelease, 'close explicitly')
  assert.equal((await resourceTransfer).phase, 'closed')
  assert(traceHas('nativeTerminalClosed'))
  assert.equal(traceHas('jobUnexpectedCancellation'), false)
  await browser?.close(); browser = undefined
  client.disconnect(); client = undefined
  await until(() => !pidAlive(hostPid), 'The drained Host did not exit')
  const afterHandover = readFileSync(join(teamHome, 'state.json'), 'utf8')
  const drainedState = JSON.parse(afterHandover)
  assert.equal(drainedState.rooms[room.id].log.filter(line => line.text?.includes('NATIVE_DRAIN_MEMBER_RESULT')).length, 1)
  assert.equal(drainedState.rooms[room.id].log.filter(line => line.text?.includes('NATIVE_DRAIN_ADMIN_SUMMARY')).length, 1)
  assert.equal(Object.values(drainedState.bots).some(bot => bot.name === 'Must not start'), false)
  const oldPid = hostPid
  const backupDirectory = join(root, 'before-service-restart')
  client = await startTeamService({ ...options, backupDirectory })
  const backup = await verifyTeamBackup(backupDirectory)
  assert(backup.files > 1)
  assert.equal(readFileSync(join(backupDirectory, 'team/state.json'), 'utf8'), afterHandover)
  assert(existsSync(join(backupDirectory, 'sessions')), 'The snapshot must retain real native history, not only the team roster')
  assert.equal(backup.version, 2)
  assert(existsSync(join(backupDirectory, 'attachments')), 'Native history attachments must be included in the offline snapshot')
  const backupManifest = JSON.parse(readFileSync(join(backupDirectory, 'manifest.json'), 'utf8'))
  for (const attachment of [uploadedFile.file, uploadedImage.image]) assert(backupManifest.files.some(file => file.path.startsWith('attachments/') && file.sha256 === attachment.attachmentId.slice('sha256:'.length)))
  assert.equal(existsSync(join(backupDirectory, 'team/runtime')), false)
  hostPid = client.hello.pid
  assert.notEqual(hostPid, oldPid)
  assert.notEqual(client.hello.generation, generation)
  assert.equal(readFileSync(join(teamHome, 'state.json'), 'utf8'), afterHandover)
  const restoredConnection = await client.request('team.connect')
  browser = await chromium.launch({ headless: true, executablePath: process.env.SEAL_TEST_CHROMIUM })
  const restoredContext = await browser.newContext()
  await restoredContext.request.get(restoredConnection.url)
  const restoredResponse = await restoredContext.request.post(new URL('api/bot', restoredConnection.url).href, { data: { endpoint: 'schedules', payload: {} } })
  const restoredSchedules = await restoredResponse.json()
  assert.equal(restoredSchedules.ok, true)
  assert.equal(restoredSchedules.value.tasks.find(task => task.title === 'Drain timer').state, 'finished')
  assert.equal(readFileSync(trace, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(row => Object.hasOwn(row, 'timerDuringDrain')).length, 1)
  const restoredApi = async (endpoint, payload) => {
    const response = await restoredContext.request.post(new URL('api/bot', restoredConnection.url).href, { data: { endpoint, payload } })
    const result = await response.json()
    assert(result.ok, JSON.stringify(result.error))
    return result.value
  }
  const pairedAfterRestart = await restoredApi('remote-state', {})
  assert.equal(pairedAfterRestart.running, false)
  assert.equal(pairedAfterRestart.devices[0].id, pairingGrant.deviceId)
  assert(!JSON.stringify(pairedAfterRestart).includes(pairingGrant.token))
  const listening = await restoredApi('remote-start', { host: '127.0.0.1', port: 0 })
  const reconnectOffer = { ...pairingGrant, endpoint: `ws://127.0.0.1:${listening.address.port}/chatchat` }
  remoteClient = await connectRemote(reconnectOffer)
  assert.equal((await remoteClient.request('runtime-status', {})).ok, true)
  const restartedSync = await syncFor(remoteClient).events(groupSync.cursor)
  assert.equal(restartedSync.reset, true)
  assert.notEqual(restartedSync.cursor.run, groupSync.cursor.run)
  assert.equal(restartedSync.state.rooms.find(entry => entry.id === room.id).preview, 'Admin：NATIVE_DRAIN_ADMIN_SUMMARY')
  assert.deepEqual(Buffer.concat(await Array.fromAsync(filesFor(remoteClient).download({ attachment: uploadedFile.file }))), fileBytes)
  await restoredApi('remote-revoke-device', { deviceId: pairingGrant.deviceId })
  await assert.rejects(remoteClient.request('runtime-status', {}))
  await assert.rejects(connectRemote(reconnectOffer))
  remoteClient.disconnect(); remoteClient = undefined
  await restoredApi('remote-stop', {})
  assert.deepEqual((await restoredApi('remote-state', {})).devices, [])
  assert.equal(readFileSync(join(teamHome, 'state.json'), 'utf8'), afterHandover)
  await browser?.close(); browser = undefined
  await stopRuntime({ home: options.runtimeHome })
  client.disconnect(); client = undefined
  await until(() => !pidAlive(hostPid), 'The successor Host did not stop before the policy check')
  const patch = join(profileDirectory, 'cordis.patch.yml')
  writeFileSync(patch, readFileSync(patch, 'utf8') + '- id: web-runtime\n  config:\n    openBrowser: false\n    printUrl: false\n    surfaceContext: false\n    publicUrl: http://example.invalid/\n')
  await assert.rejects(startTeamService(options), /exited|did not become ready/)
  assert(readFileSync(join(options.runtimeHome, 'team.log'), 'utf8').includes('must use and advertise its loopback listener'), 'Expected the native local-only policy refusal; inspect the private fixture log')
  const evidence = { hostPid, sameGeneration: true, nativeGroupCompletedWithoutUI: true, memberResultCount: 1, adminSummaryCount: 1, nativeComposer: true, refusedNonlocalNativeUrl: true,
    rejectedNativePromptDuringDrain: true, cancelledAndRestartedDrain: true, nativeScheduleDuringDrain: true, nativeScheduleOnceAcrossHandover: true, nativeJobSurvivedDrainAndCancel: true, nativeJobCompletionDelivered: true, nativeTerminalBlockedRelease: true, nativeApprovalDuringDrain: true, groupFinishedBeforeHandover: true, successorRetainedExactTeam: true, offlineBackupVerifiedBeforeStartup: true, nativeHistoryIncludedInBackup: true, nativeCredentialPairing: true, remoteGrantSurvivedNativeRestart: true, revokedRemoteTokenRefused: true, remoteManagementKeptLocal: true, remoteRevocationDuringDrain: true, syncResumedOfflineNativeEvents: true, syncSnapshotRetainedGroupPreview: true, syncRestartResetToNativeState: true, nativeRemoteFileStream: true, nativeFileReceiptAdmission: true, nativeForeignFileReceiptRefused: true, nativeAttachmentTraversalRefused: true, nativeRemoteImageValidation: true, nativeFileAbortDuringDrain: true, nativeAttachmentsIncludedInBackup: true, nativeFileRetainedAfterHandover: true }
  if (nativeMobile) evidence.nativeMobile = nativeMobile
  writeFileSync(join(root, 'evidence.json'), JSON.stringify(evidence, null, 2))
  console.log(JSON.stringify(evidence))
} finally {
  remoteClient?.disconnect(); remoteDrainClient?.disconnect()
  writeFileSync(release, 'cleanup')
  writeFileSync(drainRelease, 'cleanup')
  writeFileSync(jobRelease, 'cleanup')
  writeFileSync(terminalRelease, 'cleanup')
  await browser?.close()
  handoverClient?.disconnect()
  client?.disconnect()
  try { await stopRuntime({ home: options.runtimeHome }) } catch {}
  const deadline = Date.now() + 15000
  while (hostPid && pidAlive(hostPid) && Date.now() < deadline) await delay(30)
  if (hostPid) assert.equal(pidAlive(hostPid), false, 'The owned native team Host must stop')
}
