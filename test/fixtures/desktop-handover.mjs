import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { randomBytes, createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

const home = process.env.CHATCHAT_TEST_DESKTOP_HOME, output = process.env.CHATCHAT_TEST_DESKTOP_BUILD
assert(home && resolve(home) === resolve(process.env.HOME), 'The desktop fixture requires an isolated HOME')
const { DesktopHostProcess } = await import(pathToFileURL(join(output, 'host-process.mjs')).href)
const { receiveTeamHandover, hasTeamHandover, isTeamHandoverStatus } = await import(pathToFileURL(join(output, 'team-handover.mjs')).href)
const until = async (check, message) => { const deadline = Date.now() + 30000; while (Date.now() < deadline) { if (await check()) return; await delay(40) } assert.fail(message) }
const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
const status = { phase: 'accepting', id: null, admissions: 0, agents: 0, resources: [] }
const replies = []
assert.equal(await receiveTeamHandover({ type: 'other' }, () => assert.fail('foreign IPC must not query the team'), async () => {}, async reply => replies.push(reply)), false)
await receiveTeamHandover({ type: 'team-handover', requestId: 1, action: 'unknown' }, () => assert.fail('invalid action must not query the team'), async () => {}, async reply => replies.push(reply))
assert.match(replies.pop().error, /Invalid/)
assert.equal(hasTeamHandover({ protocolVersion: 0 }), false)
assert.equal(isTeamHandoverStatus({ ...status, admissions: -1 }), false)
await receiveTeamHandover({ type: 'team-handover', requestId: 2, action: 'status' }, () => undefined, async () => {}, async reply => replies.push(reply))
assert.equal(replies.pop().code, 'bot/unavailable')

for (const mode of ['unsupported', 'invalid', 'disconnected']) {
  const entry = join(home, `fake-${mode}.cjs`)
  writeFileSync(entry, `
    process.send({type:'ready',url:'http://127.0.0.1/',injections:[],${mode === 'unsupported' ? '' : 'teamHandover:true'}})
    process.on('message',message=>{
      if(message.type==='shutdown') process.send({type:'shutdown-complete'},()=>process.exit(0))
      else if(message.type==='team-handover') {
        ${mode === 'invalid' ? "process.send({type:'team-handover',requestId:message.requestId,status:{phase:'draining'}})" : "process.exit(0)"}
      }
    })
  `)
  const candidate = new DesktopHostProcess(process.execPath, home, home, undefined, process.env, undefined, undefined, undefined, entry)
  try {
    const ready = await candidate.start()
    if (mode === 'unsupported') {
      assert.deepEqual(ready, { url: 'http://127.0.0.1/', injections: [] }, 'An unmodified Host keeps its original ready response')
      await assert.rejects(candidate.controlTeam('drain'), /does not provide/)
      await candidate.stop(true)
    } else await assert.rejects(candidate.controlTeam(mode === 'disconnected' ? 'finish' : 'status', 'drain-id'), mode === 'disconnected' ? /stopped/ : /invalid IPC/)
  } finally { await candidate.stop() }
}

const nativeHome = join(home, 'data'), profile = join(nativeHome, 'profiles/desktop'), runtime = join(home, 'runtime')
const anchor = process.env.CHATCHAT_TEST_INSTALLATION_ANCHOR, sdkRoot = dirname(anchor), sdk = createRequire(anchor)
mkdirSync(join(profile, 'node_modules'), { recursive: true }); mkdirSync(runtime)
for (const name of ['package.json', 'cordis.patch.yml', 'host.cordis.patch.yml']) writeFileSync(join(runtime, name), readFileSync(join(sdkRoot, name)))
symlinkSync(process.env.CHATCHAT_TEST_PLUGIN_ROOT, join(profile, 'node_modules/dsh-chatchat'), 'junction')
writeFileSync(join(profile, 'package.json'), JSON.stringify({ private: true, type: 'module', dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-chatchat'] } }, dependencies: { 'dsh-chatchat': `file:${process.env.CHATCHAT_TEST_PLUGIN_ROOT}` } }))
const permissionFile = join(home, 'permission-checked.json'), fileRoot = join(home, 'file-workspace')
mkdirSync(fileRoot); writeFileSync(join(fileRoot, 'native-fixture.txt'), 'Native Desktop file fixture')
const backend = join(profile, 'backend.mjs'), release = join(home, 'job-release'), readyFile = join(home, 'job-ready.json'), cancelled = join(home, 'job-cancelled')
const producer = join(home, 'producer.cjs')
writeFileSync(producer, `const fs=require('node:fs');fs.writeFileSync(${JSON.stringify(readyFile)},JSON.stringify({pid:process.pid}));const deadline=Date.now()+60000;const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(release)})){clearInterval(timer);console.log('DESKTOP_JOB_COMPLETED')}else if(Date.now()>deadline)process.exit(2)},20)`)
writeFileSync(backend, `import { writeFileSync } from 'node:fs'; import { LlmAdapter } from '@deepseek-ai/dsh-llm'; let ctx; const started = new Set(), checked = new Set();
  const model=(provider,id)=>({provider,id,name:id,inputModalities:['text'],context:{contextWindow:100000}});
  class Backend extends LlmAdapter {
    async listModels(provider){return [model(provider,'default')]}
    async resolveModel(provider,id){return model(provider,id)}
    async *stream(options){
      if(JSON.stringify(options.messages).includes('DESKTOP_PERMISSION_PROBE')&&!checked.has(options.sessionId)){
        checked.add(options.sessionId);const snapshot=await ctx.get('desktopPermissions').query('microphone');writeFileSync(${JSON.stringify(permissionFile)},JSON.stringify(snapshot));
      }
      if(JSON.stringify(options.messages).includes('DESKTOP_JOB_START')&&!started.has(options.sessionId)){
        started.add(options.sessionId);
        const id=ctx.get('jobs').start({kind:'desktop-fixture',label:'Native desktop handover fixture',owner:options.sessionId,run(job){
          const child=ctx.get('subprocess').spawn({argv:[process.execPath,${JSON.stringify(producer)}],cwd:${JSON.stringify(home)},stdio:{stdin:'ignore',stdout:{maxBytes:4096},stderr:{maxBytes:4096}},graceMs:1000,env:{ELECTRON_RUN_AS_NODE:'1'}});
          const done=(async()=>{const result=await child.done;if(!await child.waitForExit())throw new Error('Producer did not release its range');job.append(child.collected.stdout.readFrom(0).text,{channel:'stdout'});return {status:result.exitCode===0?'completed':'failed'}})().catch(error=>({status:'failed',detail:String(error)}));
          return {done,cancel(){writeFileSync(${JSON.stringify(cancelled)},'unexpected');child.terminate()}}
        }});if(typeof id!=='string')throw new Error('Native start must stay synchronous');
      }
      const text='DESKTOP_PROBE_READY';yield {type:'block-start',index:0,blockType:'text'};yield {type:'text-delta',index:0,text};yield {type:'block-end',index:0,block:{type:'text',text}};yield {type:'finish',reason:{kind:'stop'}};
    }
  }
  export const inject=['llm'];export function apply(context){ctx=context;ctx.llm.registerAdapter(['desktop-fixture'],new Backend())}
`)
writeFileSync(join(profile, 'cordis.patch.yml'), `- insert:\n    - id: desktop-handover-fixture\n      name: ${JSON.stringify(backend.replaceAll('\\', '/'))}\n- id: seal-harness-seal-dot\n  config:\n    memory: false\n`)
let token = randomBytes(32).toString('base64url')
const env = { ...process.env, DSH_HOME: nativeHome, DSH_NEXT_NATIVE_TOKEN: token, DSH_NEXT_PREFERENCES: JSON.stringify({ browserAccess: false, port: 0 }), DSH_NEXT_TRUSTED_HOSTS: '[]' }
const failures = []
let host = new DesktopHostProcess(process.execPath, runtime, profile, undefined, env, error => failures.push(error), join(home, 'missing-primary'), undefined, join(output, 'entry.mjs'))
const serviceMode = process.env.CHATCHAT_TEST_DESKTOP_SERVICE === '1'
if (serviceMode) {
  const { createDesktopServiceClient } = await import(pathToFileURL(join(process.env.CHATCHAT_TEST_PLUGIN_ROOT, 'src/service/index.js')).href)
  mkdirSync(join(runtime, 'lib'))
  writeFileSync(join(runtime, 'lib/host.js'), `import ${JSON.stringify(pathToFileURL(join(output, 'entry.mjs')).href)}`)
  host = createDesktopServiceClient({ runtimeHome: join(home, 'desktop-service'), profileDirectory: profile, installationAnchor: anchor,
    dshHome: nativeHome, teamHome: join(nativeHome, 'dsh-chatchat'), desktopModule: join(output, 'host-process.mjs'),
    runtimeDirectory: runtime, executable: process.execPath, primaryRuntime: join(home, 'missing-primary'),
    environment: { NODE_OPTIONS: '--import=' + pathToFileURL(join(output, 'sdk.mjs')).href,
      DSH_NEXT_PREFERENCES: env.DSH_NEXT_PREFERENCES, DSH_NEXT_TRUSTED_HOSTS: '[]' } }, { onFailure: error => failures.push(error), onPermission: async (action, permission) => { assert.equal(action, 'query'); assert.equal(permission, 'microphone'); return { permission, status: 'denied', canRequest: false, canOpenSettings: true } } })
}
let jobPid, finish, servicePid
try {
  let ready = await host.start()
  if (serviceMode) { token = ready.nativeToken; servicePid = host.servicePid }
  assert.equal(ready.teamHandover, true)
  assert.equal((await host.controlTeam('status')).phase, 'accepting')
  const contract = sdk('./package.json')
  assert.equal(contract.version, '2.0.24-next')
  const nativeHeader = 'x-dsh-desktop-renderer'
  const login = await fetch(ready.url, { redirect: 'manual', headers: { [nativeHeader]: token } })
  const cookie = login.headers.get('set-cookie')?.split(';')[0]
  await login.body?.cancel()
  assert.equal(login.status, 303)
  assert(cookie)
  const api = async (endpoint, payload) => {
    const response = await fetch(new URL('api/bot', ready.url), { method: 'POST', headers: { cookie, [nativeHeader]: token, 'content-type': 'application/json' }, body: JSON.stringify({ endpoint, payload }) })
    const result = await response.json();assert(result.ok, JSON.stringify(result.error));return result.value
  }
  const bot = await api('create-bot', { name: 'Desktop Probe', model: 'desktop-fixture/default', workDir: fileRoot })
  if (serviceMode) {
    await api('send', { sessionId: bot.id, text: 'DESKTOP_PERMISSION_PROBE' })
    await until(() => existsSync(permissionFile), 'Native HostPermissions did not receive the desktop reply')
    assert.equal(JSON.parse(readFileSync(permissionFile, 'utf8')).status, 'denied')
    const { sessionFileAddress } = await import('@deepseek-ai/dsh-util-workspace-path')
    const resource = await host.dragResources.resolve(sessionFileAddress(bot.id, 'native-fixture.txt'), new AbortController().signal)
    assert.equal(resource.size, Buffer.byteLength('Native Desktop file fixture'))
    assert.equal(resource.sha256, createHash('sha256').update('Native Desktop file fixture').digest('hex'))
  }
  await api('send', { sessionId: bot.id, text: 'DESKTOP_JOB_START' })
  await until(() => existsSync(readyFile), 'The real desktop Job never started')
  jobPid = JSON.parse(readFileSync(readyFile, 'utf8')).pid
  if (serviceMode) {
    const pid = host.pid
    await host.detach()
    assert(alive(pid)); assert(alive(jobPid))
    await until(async () => {
      const { connectDesktopTeamService } = await import(pathToFileURL(join(process.env.CHATCHAT_TEST_PLUGIN_ROOT, 'src/service/index.js')).href)
      const options = { runtimeHome: join(home, 'desktop-service'), profileDirectory: profile, installationAnchor: anchor,
        dshHome: nativeHome, teamHome: join(nativeHome, 'dsh-chatchat'), desktopModule: join(output, 'host-process.mjs'), runtimeDirectory: runtime,
        executable: process.execPath, primaryRuntime: join(home, 'missing-primary') }
      const connection = await connectDesktopTeamService(options)
      try { return !(await connection.request('status')).desktopAttached } finally { connection.disconnect() }
    }, 'Desktop attachment did not detach')
    const { createDesktopServiceClient } = await import(pathToFileURL(join(process.env.CHATCHAT_TEST_PLUGIN_ROOT, 'src/service/index.js')).href)
    host = createDesktopServiceClient({ runtimeHome: join(home, 'desktop-service'), profileDirectory: profile, installationAnchor: anchor,
      dshHome: nativeHome, teamHome: join(nativeHome, 'dsh-chatchat'), desktopModule: join(output, 'host-process.mjs'), runtimeDirectory: runtime,
      executable: process.execPath, primaryRuntime: join(home, 'missing-primary') }, { onFailure: error => failures.push(error) })
    ready = await host.start()
    assert.equal(ready.hostPid, pid); assert.equal(ready.nativeToken, token)
    assert.equal(typeof host.dragResources?.resolve, 'function')
    assert(Array.isArray(await host.collectInjections()))
  }
  const first = await host.controlTeam('drain')
  assert(first.resources.some(row => row.kind === 'job' && row.sessionId === bot.id))
  let completed = false
  finish = host.controlTeam('finish', first.id).then(value => { completed = true; return value })
  void finish.catch(() => {})
  await delay(10500)
  assert.equal(completed, false, 'A long native handover must wait past the ordinary control deadline')
  assert.equal((await host.controlTeam('status')).phase, 'draining')
  assert(alive(jobPid))
  await host.controlTeam('resume', first.id)
  await assert.rejects(finish, serviceMode ? /handover was cancelled/ : { code: 'bot/drain-cancelled' })
  assert(alive(jobPid))
  assert.equal(existsSync(cancelled), false)
  const second = await host.controlTeam('drain')
  await assert.rejects(host.controlTeam('finish', first.id), serviceMode ? /no longer pending/ : { code: 'bot/stale' })
  finish = host.controlTeam('finish', second.id)
  void finish.catch(() => {})
  writeFileSync(release, 'complete')
  assert.equal((await finish).phase, 'closed')
  await until(() => !alive(jobPid), 'The native producer did not exit normally')
  assert.equal(existsSync(cancelled), false)
  if (serviceMode) await host.detach()
  else await host.stop(true)
  assert.deepEqual(failures, [])
  console.log(JSON.stringify({ detachedDesktopService: serviceMode, nativePermissionBridge: serviceMode, nativeFileAuthorization: serviceMode, nativeDesktopHost: true, protocolOne: true, longFinishDidNotTimeout: true, concurrentCancelPreservedJob: true, staleDrainRefused: true, completedBeforeGracefulStop: true, unsupportedHostKeptOriginalReadyAndStop: true, invalidReplyRefused: true, disconnectRejectedPendingFinish: true }))
} finally {
  writeFileSync(release, 'cleanup')
  if (serviceMode) {
    const { stopRuntime } = await import(pathToFileURL(join(process.env.CHATCHAT_TEST_PLUGIN_ROOT, 'lib/core/dist/runtime/client.js')).href)
    await stopRuntime({ home: join(home, 'desktop-service') }).catch(() => {})
    await host.detach().catch(() => {})
    if (servicePid) await until(() => !alive(servicePid), 'The desktop supervisor did not exit')
  } else await host.stop().catch(() => {})
}
