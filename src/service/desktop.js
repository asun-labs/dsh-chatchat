import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { readFileSync, mkdirSync } from 'node:fs'
import { hostname } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { startTeamRuntime, connectTeamRuntime, serveTeamRuntime } from '../core/runtime/team.js'
import { setTimeout as delay } from 'node:timers/promises'
import { homeLock, pidAlive } from '../core/home-lock.js'
import { serviceDescriptor } from './profile.js'
import { backupTeamService } from './backup.js'

export function desktopServiceDescriptor(options) {
  const base = serviceDescriptor(options), desktop = {}
  for (const key of ['desktopModule', 'runtimeDirectory', 'executable']) {
    if (typeof options?.[key] !== 'string' || !isAbsolute(options[key]) || options[key].includes('\0')) throw new Error(`An absolute ${key} is required`)
    desktop[key] = resolve(options[key])
  }
  if (options.primaryRuntime !== undefined) {
    if (typeof options.primaryRuntime !== 'string' || !isAbsolute(options.primaryRuntime) || options.primaryRuntime.includes('\0')) throw new Error('An absolute primaryRuntime is required')
    desktop.primaryRuntime = resolve(options.primaryRuntime)
  }
  desktop.desktopSha256 = createHash('sha256').update(readFileSync(desktop.desktopModule)).digest('hex')
  const { identity: _, ...fields } = base
  return { ...fields, ...desktop, identity: createHash('sha256').update(JSON.stringify({ ...fields, ...desktop })).digest('hex') }
}

export function startDesktopTeamService(options) {
  const descriptor = desktopServiceDescriptor(options)
  const start = () => startTeamRuntime({ home: options.runtimeHome, identity: descriptor.identity,
    entry: fileURLToPath(new URL('./desktop-runner.js', import.meta.url)), args: [options.runtimeHome, JSON.stringify(descriptor)], environment: options.environment })
  if (options.backupDirectory === undefined) return start()
  return (async () => {
    try { return await connectDesktopTeamService(options) }
    catch (error) { if (!['ENOENT', 'ECONNREFUSED', 'ECONNRESET', 'EPIPE'].includes(error.code)) throw error }
    await backupTeamService(options)
    return start()
  })()
}
export async function stopDesktopTeamService(options) {
  let connection
  try { connection = await connectDesktopTeamService(options) }
  catch (error) { if (['ENOENT', 'ECONNREFUSED'].includes(error.code)) return; throw error }
  const pid = connection.hello.pid
  try { await connection.request('stop') } finally { connection.disconnect() }
  const deadline = Date.now() + 10000
  while (pidAlive(pid) && Date.now() < deadline) await delay(25)
  if (pidAlive(pid)) throw new Error('The desktop team service did not stop')
}
export function connectDesktopTeamService(options) {
  return connectTeamRuntime({ home: options.runtimeHome, identity: desktopServiceDescriptor(options).identity })
}

// The original DesktopHostProcess remains the sole owner of native IPC and shutdown.
export async function openDesktopTeamHost(options) {
  const descriptor = desktopServiceDescriptor(options)
  if (options.desktopSha256 !== undefined && options.desktopSha256 !== descriptor.desktopSha256) throw new Error('Desktop Host code changed before startup')
  if (resolve(process.env.DSH_HOME ?? '') !== descriptor.dshHome) throw new Error('The desktop team Host requires its explicit DSH_HOME')
  mkdirSync(descriptor.teamHome, { recursive: true })
  const probe = homeLock(join(descriptor.teamHome, 'state.lock'))
  try { if (probe.claim() !== undefined) throw new Error('Stop the current team Host before starting a desktop service') }
  finally { probe.release() }
  const { DesktopHostProcess, isOperationEvidence } = await import(pathToFileURL(descriptor.desktopModule).href)
  if (typeof DesktopHostProcess?.prototype.controlTeam !== 'function' || typeof isOperationEvidence !== 'function' || !Object.getOwnPropertyDescriptor(DesktopHostProcess.prototype, 'pid')?.get) throw new Error('The desktop Host requires handover protocol 1')
  const token = randomBytes(32).toString('base64url')
  let adapter
  const host = new DesktopHostProcess(descriptor.executable, descriptor.runtimeDirectory, descriptor.profileDirectory, undefined,
    { ...process.env, DSH_HOME: descriptor.dshHome, DSH_NEXT_NATIVE_TOKEN: token },
    error => adapter?.failed(error), descriptor.primaryRuntime, undefined, join(descriptor.runtimeDirectory, 'lib/host.js'),
    () => adapter?.event({ type: 'restart' }), notification => adapter?.event({ type: 'notification', notification }),
    (chunk, stream, pid) => { if (stream === 'stderr') process.stderr.write(chunk); adapter?.event({ type: 'log', chunk, stream, pid }) }, () => adapter?.event({ type: 'terminal' }), (action, permission) => adapter.permission(action, permission),
    session => adapter?.platformSession(session), request => adapter?.event({ type: 'platform-login', request }),
    input => adapter?.event({ type: 'diagnostic', input }),
    { memory: (usage, pid) => adapter?.event({ type: 'memory', usage, pid }), exited: (exit, pid) => adapter?.event({ type: 'exit', exit, pid }), operation: message => { if (isOperationEvidence?.(message) !== true) return false; adapter?.event({ type: 'operation', message }); return true } })
  adapter = desktopHostAdapter(host, { teamHome: descriptor.teamHome, profile: descriptor.profileDirectory })
  void host.start().then(ready => {
    if (ready.teamHandover !== true) throw new Error('The Native Host does not support desktop handover')
    const url = new URL(ready.url)
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !Array.isArray(ready.injections)) throw new Error('Invalid native Desktop Host readiness')
    const owner = JSON.parse(readFileSync(join(descriptor.teamHome, 'state.lock'), 'utf8'))
    if (!Number.isSafeInteger(owner.pid) || owner.pid < 1 || owner.host !== hostname() || owner.pid !== host.pid) throw new Error('The native child did not acquire the team')
    adapter.ready({ ...ready, nativeToken: token, hostPid: owner.pid, fileDrag: !!host.dragResources })
  }).catch(async error => { adapter.failed(error); await host.stop().catch(() => {}) })
  return adapter.host
}

export async function serveDesktopTeamService(options) {
  const descriptor = desktopServiceDescriptor(options)
  if (descriptor.identity !== options.identity) throw new Error('The desktop service identity changed')
  return serveTeamRuntime({ home: options.runtimeHome, identity: descriptor.identity, openHost: () => openDesktopTeamHost(options) })
}

export function desktopHostAdapter(host, { teamHome, profile }) {
  let ready, session = null, owner, closed, failure, resolveReady, rejectReady
  const readiness = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject })
  void readiness.catch(() => {})
  const permissions = new Map(), drags = new Map()
  const unavailable = () => new Error('Desktop client is unavailable')
  const detach = client => {
    if (owner?.client !== client) return
    owner = undefined
    for (const pending of permissions.values()) pending.reject(unavailable())
    permissions.clear()
    for (const drag of drags.values()) drag.abort(unavailable())
    drags.clear()
  }
  const event = value => {
    const current = owner
    if (current) {
      try { void Promise.resolve(current.emit(value)).catch(() => detach(current.client)) } catch { detach(current.client) }
    }
  }
  const requireOwner = (client, request, reply = false) => {
    if (!owner || failure || closed || (reply ? request.lease !== owner.lease : client !== owner.client)) throw unavailable()
  }
  const adapter = {
    ready: value => { ready = value; resolveReady(value) },
    event,
    platformSession(value) { session = value; event({ type: 'platform-session', session: value }) },
    failed(error) { failure = error; rejectReady(error); if (owner) { event({ type: 'failure', message: error.message }); detach(owner.client) } },
    async permission(action, permission) {
      if (!owner || failure || closed) throw unavailable()
      const id = randomUUID()
      let timer
      try {
        return await new Promise((resolve, reject) => {
          permissions.set(id, { resolve, reject })
          timer = setTimeout(() => reject(new Error('Desktop permission reply timed out')), 5000)
          event({ type: 'permission', id, action, permission })
        })
      } finally { clearTimeout(timer); permissions.delete(id) }
    },
    host: {
      status: async () => ({ profile, teamHome, handover: await host.controlTeam('status'), desktopAttached: !!owner }),
      connection: () => { if (failure || closed || !ready) throw unavailable(); return { url: ready.url } },
      drain: () => host.controlTeam('drain'), resume: id => host.controlTeam('resume', id), handover: async id => { const result = await host.controlTeam('finish', id); await host.stop(true); return result },
      close: () => closed ??= (async () => { if (owner) detach(owner.client); await host.stop() })(),
      channel: {
        disconnect: detach,
        async request(client, request, emit) {
          if (!request || typeof request.command !== 'string') throw new Error('A desktop command is required')
          if (request.command === 'attach') {
            if (owner || failure || closed) throw unavailable()
            owner = { client, emit, lease: randomUUID() }
            return { ready, session, lease: owner.lease }
          }
          if (request.command === 'ready') { requireOwner(client, request, true); return readiness }
          if (request.command === 'permission-result') {
            requireOwner(client, request, true)
            const pending = permissions.get(request.permissionId)
            if (!pending) throw new Error('Stale desktop permission reply')
            if (typeof request.error === 'string') pending.reject(new Error(request.error))
            else pending.resolve(request.snapshot)
            permissions.delete(request.permissionId)
            return { accepted: true }
          }
          if (request.command === 'drag-cancel') {
            requireOwner(client, request, true)
            drags.get(request.dragId)?.abort(unavailable())
            return { cancelled: true }
          }
          requireOwner(client, request)
          if (request.command === 'injections') return host.collectInjections()
          if (request.command === 'startup-entries') return host.startupEntries()
          if (request.command === 'logging') {
            if (!request.value || typeof request.value.developerLogging !== 'boolean' || !['debug', 'info', 'warn', 'error'].includes(request.value.logLevel)) throw new Error('Invalid desktop logging')
            await host.setLogging(request.value); return { applied: true }
          }
          if (request.command === 'browser-access') {
            if (typeof request.enabled !== 'boolean') throw new Error('Invalid desktop browser access')
            await host.setBrowserAccess(request.enabled); return { applied: true }
          }
          if (request.command === 'update-tasks') {
            if (!['inspect', 'lock', 'unlock'].includes(request.action)) throw new Error('Invalid desktop update action')
            return host.updateTasks(request.action)
          }
          if (request.command === 'drag') {
            if (!host.dragResources || typeof request.address !== 'string' || typeof request.dragId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(request.dragId) || drags.has(request.dragId)) throw new Error('Invalid desktop file drag')
            const controller = new AbortController()
            drags.set(request.dragId, controller)
            try { return await host.dragResources.resolve(request.address, controller.signal) }
            finally { drags.delete(request.dragId) }
          }
          throw new Error('Unknown desktop command')
        },
      },
    },
  }
  return adapter
}


export function createDesktopServiceClient(options, callbacks = {}) {
  let client, attachment, starting, intentional = false, failed = false, ending = false
  let queue = []
  const auxiliaryConnections = new Set()
  const fail = error => { if (intentional || failed || ending) return; failed = true; callbacks.onPlatformSession?.(null); callbacks.onFailure?.(error) }
  const auxiliary = async (command, payload, requestOptions) => {
    const connection = await connectDesktopTeamService(options)
    if (intentional) { connection.disconnect(); throw new Error('Desktop attachment was cancelled') }
    auxiliaryConnections.add(connection)
    try { return await connection.request('team.channel', { command, ...payload, lease: attachment?.lease }, requestOptions) }
    finally { auxiliaryConnections.delete(connection); connection.disconnect() }
  }
  const receive = async event => {
    if (event.type !== 'team.channel.message' || intentional || failed) return
    if (queue) { queue.push(event); return }
    const value = event.message
    if (!value || typeof value !== 'object') return
    if (value.type === 'permission') {
      try {
        if (!callbacks.onPermission) throw new Error('Desktop permissions are unavailable')
        const snapshot = await callbacks.onPermission(value.action, value.permission)
        if (!intentional && !failed) await auxiliary('permission-result', { permissionId: value.id, snapshot })
      } catch {
        if (!intentional && !failed) await auxiliary('permission-result', { permissionId: value.id, error: 'Desktop permissions are unavailable' }).catch(() => {})
      }
    } else if (value.type === 'platform-session') callbacks.onPlatformSession?.(value.session)
    else if (value.type === 'platform-login') callbacks.onPlatformLogin?.(value.request)
    else if (value.type === 'notification') callbacks.onNotification?.(value.notification)
    else if (value.type === 'restart') callbacks.onRestart?.()
    else if (value.type === 'terminal') callbacks.onTerminal?.()
    else if (value.type === 'log') callbacks.onLog?.(value.chunk, value.stream, value.pid)
    else if (value.type === 'diagnostic') callbacks.onDiagnostic?.(value.input)
    else if (value.type === 'memory') callbacks.observer?.memory?.(value.usage, value.pid)
    else if (value.type === 'exit') callbacks.observer?.exited?.(value.exit, value.pid)
    else if (value.type === 'operation') callbacks.observer?.operation?.(value.message)
    else if (value.type === 'failure') fail(new Error(value.message))
  }
  const request = (command, payload = {}, timeout) => {
    if (!client || !attachment || intentional || failed) return Promise.reject(new Error('Desktop service is unavailable'))
    return client.request('team.channel', { command, ...payload }, timeout === undefined ? undefined : { timeoutMs: timeout })
  }
  const api = {
    get pid() { return attachment?.ready?.hostPid },
    get servicePid() { return client?.hello.pid },
    start() {
      return starting ??= (async () => {
        client = await startDesktopTeamService(options)
        try {
          if (intentional) throw new Error('Desktop attachment was cancelled')
          if (!client.hello.capabilities.includes('host-channel')) throw new Error('The team service does not provide a desktop channel')
          client.onClose(error => fail(error ?? new Error('Desktop service disconnected')))
          client.onEvent(event => { void receive(event).catch(fail) })
          attachment = await client.request('team.channel', { command: 'attach' })
          if (intentional) throw new Error('Desktop attachment was cancelled')
          const pending = queue; queue = null
          for (const event of pending) void receive(event).catch(fail)
          attachment.ready ??= await auxiliary('ready', {}, { timeoutMs: null })
          const ready = attachment.ready
          if (!ready || typeof ready.nativeToken !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(ready.nativeToken) || !Number.isSafeInteger(ready.hostPid) || ready.hostPid < 1 || typeof attachment.lease !== 'string') throw new Error('Invalid desktop service attachment')
          const url = new URL(ready.url)
          if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !Array.isArray(ready.injections)) throw new Error('Invalid desktop service readiness')
          callbacks.onPlatformSession?.(attachment.session)
          return ready
        } catch (error) { await api.detach(); throw error }
      })()
    },
    collectInjections: () => request('injections'), startupEntries: () => request('startup-entries'),
    setLogging: value => request('logging', { value }), setBrowserAccess: enabled => request('browser-access', { enabled }),
    updateTasks: action => request('update-tasks', { action }),
    async controlTeam(action, drainId) {
      if (!attachment || intentional || failed) throw new Error('Desktop service is unavailable')
      const connection = await connectDesktopTeamService(options)
      try {
        if (action === 'status') return (await connection.request('status')).handover
        const commands = { drain: 'team.drain', resume: 'team.resume', finish: 'team.handover' }
        if (!commands[action]) throw new Error('Invalid desktop handover action')
        if (action === 'finish') ending = true
        try { return await connection.request(commands[action], { drainId }) }
        catch (error) { if (action === 'finish') ending = false; throw error }
      } finally { connection.disconnect() }
    },
    get dragResources() {
      if (!attachment?.ready?.fileDrag) return undefined
      return { async resolve(address, signal) {
        signal.throwIfAborted()
        const dragId = randomUUID(), cancel = () => { void auxiliary('drag-cancel', { dragId }).catch(() => {}) }
        signal.addEventListener('abort', cancel, { once: true })
        try {
          const value = await request('drag', { address, dragId }, 15000)
          signal.throwIfAborted(); return value
        } finally { signal.removeEventListener('abort', cancel) }
      } }
    },
    async detach() {
      intentional = true
      try { callbacks.onPlatformSession?.(null) } finally { client?.disconnect(); for (const connection of auxiliaryConnections) connection.disconnect(); auxiliaryConnections.clear() }
    },
    async stop(requireGraceful = true) {
      if (!requireGraceful) { await api.detach(); await stopDesktopTeamService(options); return }
      if (!client || intentional) return
      if (ending) { await api.detach(); return }
      const drain = await api.controlTeam('drain')
      // Native completion and graceful child exit are acknowledged before the service closes.
      await api.controlTeam('finish', drain.id)
      await api.detach()
    },
  }
  return api
}
