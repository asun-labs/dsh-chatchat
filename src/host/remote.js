import { createHash } from 'node:crypto'
import { hostname, networkInterfaces } from 'node:os'
import { createSyncHost } from '../core/sync.js'
import { createFileTransferHost, FILE_LIMITS } from '../core/file-transfer.js'
import { runtimeScope } from './runtime-scope.js'
import { serveRemote, createRemoteAccess } from '../core/remote.js'
import { installIdentityBoundary, serviceIdentity } from './identity-boundary.js'

export function install(rt) {
  let server, starting, managed, disposed = false
  const sync = createSyncHost({ snapshot: () => rt.captureBotSnapshot(), subscribe: listener => rt.onFeed?.(listener) ?? (() => {}), scope: () => runtimeScope(rt, 'sync').home, execution: { kind: 'host', name: hostname() } })
  rt.syncEndpoint = (method, body, connection) => {
    const identity = installIdentityBoundary(rt).capture()
    const answer = sync.handle(method, body, { owner: connection?.id ?? 'local', signal: connection?.signal, check() {
      if (disposed) throw new Error('Synchronization host is closed')
      identity(); connection?.check()
    } })
    return method === 'info' && rt.conditionalCardDismiss === true
      ? { ...answer, capabilities: [...answer.capabilities, 'conditional-card-dismiss'] }
      : answer
  }
  const files = createFileTransferHost({
    capabilities() {
      const uploads = rt.ctx.get?.('fileUploads'), attachments = rt.ctx.get?.('attachments')
      return [typeof uploads?.uploadStream === 'function' && 'upload-file', typeof uploads?.uploadImageStream === 'function' && 'upload-image', typeof attachments?.readFileStream === 'function' && 'download-file', typeof attachments?.readImage === 'function' && 'download-image'].filter(Boolean)
    },
    async upload({ kind, sessionId, name, mediaType, data, signal, check }) {
      const uploads = rt.ctx.get?.('fileUploads'), method = kind === 'image' ? 'uploadImageStream' : 'uploadStream'
      if (typeof uploads?.[method] !== 'function') throw new Error('This Native Host does not provide streamed Session uploads')
      check()
      const value = await uploads[method]({ sessionId, data, signal, ...(name === undefined ? {} : { name }), ...(kind === 'image' ? { mediaType } : {}) })
      check()
      return { ...value, sessionId }
    },
    async *read({ kind, attachment, signal, check }) {
      const attachments = rt.ctx.get?.('attachments')
      if (typeof attachments?.[kind === 'image' ? 'readImage' : 'readFileStream'] !== 'function') throw new Error('This Native Host cannot read stored attachments')
      const chunks = kind === 'image'
        ? [((await attachments?.readImage(attachment, signal)) ?? {}).data]
        : attachments?.readFileStream(attachment, signal)
      if (!chunks) throw new Error('This Native Host cannot read stored attachments')
      for await (const chunk of chunks) {
        check(); signal.throwIfAborted()
        if (!(chunk instanceof Uint8Array)) throw new Error('The Native attachment provider returned no bytes')
        for (let offset = 0; offset < chunk.byteLength; offset += FILE_LIMITS.chunkBytes) {
          check(); signal.throwIfAborted()
          yield chunk.subarray(offset, offset + FILE_LIMITS.chunkBytes)
        }
      }
      check(); signal.throwIfAborted()
    },
  })
  rt.fileTransfers = files
  rt.fileEndpoint = async (method, body, connection) => {
    const identity = installIdentityBoundary(rt).capture()
    const providers = ['fileUploads', 'attachments'].map(name => serviceIdentity(rt.ctx.get?.(name)))
    const check = () => {
      if (disposed) throw new Error('File transfer Host is closed')
      identity(); connection?.check()
      if (providers.some((provider, index) => provider !== serviceIdentity(rt.ctx.get?.(['fileUploads', 'attachments'][index])))) throw new Error('The Native attachment provider changed')
      if (method.startsWith('upload-') && rt.readOnly?.() !== undefined) throw new Error('The team Host is read-only')
    }
    if (method === 'upload-open') {
      await rt.load()
      check()
      if (typeof body?.sessionId === 'string') body = { ...body, sessionId: rt.promptSession(body.sessionId) }
    }
    return files.handle(method, body, { owner: connection?.id ?? 'local', signal: connection?.signal, check })
  }
  const addresses = () => [...new Set(['127.0.0.1', ...Object.values(networkInterfaces()).flat().filter(item => item?.family === 'IPv4' && !item.internal).map(item => item.address)])]
  async function access() {
    const credentials = rt.ctx.get?.('credentials')
    if (typeof credentials?.readRecord !== 'function' || typeof credentials?.modifyRecord !== 'function') throw new Error('The Host credential service is required for remote pairing')
    const identity = installIdentityBoundary(rt).capture()
    const identityName = rt.config?.identityService ?? 'dshChatchatIdentity'
    const owner = rt.config?.integrated === true ? (rt.ctx.get?.(identityName) ?? rt.ctx[identityName])?.getSession()?.accountId : null
    const key = 'dsh-chatchat/remote-' + createHash('sha256').update(JSON.stringify([rt.home, owner])).digest('hex')
    if (managed) {
      try { managed.check() } catch { await rt.stopBotRemote(); managed.dispose(); managed = undefined }
      if (managed?.key === key) return managed
      if (managed) { await rt.stopBotRemote(); managed.dispose(); managed = undefined }
    }
    const check = () => {
      identity()
      if (disposed || serviceIdentity(rt.ctx.get?.('credentials')) !== serviceIdentity(credentials)) throw new Error('The Host remote identity or credential service changed')
    }
    const payload = record => {
      if (record === undefined) return undefined
      if (record.kind !== 'grant') throw new Error('Unsupported Host remote credential record')
      return record.payload
    }
    let ownWrites = 0
    const api = createRemoteAccess({ check, storage: {
      async read() { check(); return payload(await credentials.readRecord(key)) },
      async modify(mutate) {
        ownWrites++
        try {
          return payload(await credentials.modifyRecord(key, async current => {
            check()
            const next = await mutate(payload(current))
            check()
            return next === undefined ? undefined : { kind: 'grant', payload: next }
          }))
        } finally { ownWrites-- }
      },
    } })
    const entry = { key, api, check }
    const off = rt.ctx.on?.('credentials/record-updated', changed => {
      if (managed !== entry || changed !== key || ownWrites) return
      api.invalidate()
      void rt.stopBotRemote().catch(() => {})
    })
    entry.dispose = () => { off?.(); api.dispose() }
    managed = entry
    return entry
  }
  rt.remoteEndpoint = async (method, body = {}) => {
    if (method === 'stop') { await rt.stopBotRemote(); return {} }
    const entry = await access()
    if (method === 'state') return { running: !!server, address: server?.address ?? null, addresses: addresses(), devices: await entry.api.list() }
    if (method === 'start') {
      const host = body.host ?? '127.0.0.1', port = body.port ?? 44237
      if (!addresses().includes(host) || !Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Choose a local interface and a valid port')
      const keyPair = await entry.api.keyPair()
      entry.check()
      let opened
      try {
        opened = await rt.startBotRemote({ host, port, keyPair, authorize: entry.api.authorize })
        entry.check()
      } catch (error) { if (opened) await rt.stopBotRemote(); throw error }
      return { running: true, address: server.address }
    }
    if (method === 'create-device') {
      if (!server) throw new Error('Start the remote connection before pairing a device')
      const { address, port } = server.address
      const device = await entry.api.createDevice(body.name)
      entry.check()
      return { ...device, endpoint: `ws://${address}:${port}/chatchat` }
    }
    if (method === 'revoke-device') {
      await entry.api.revoke(body.deviceId)
      server?.disconnectDevice(body.deviceId)
      return {}
    }
    throw new Error('Unknown remote management operation')
  }
  rt.startBotRemote = async options => {
    if (disposed || server || starting) return Promise.reject(new Error('Bot remote is already running or disposed'))
    const checkIdentity = installIdentityBoundary(rt).capture()
    const authorize = options?.authorize
    if (typeof authorize !== 'function') return Promise.reject(new Error('A Host device authorization port is required'))
    starting = (async () => {
      const opened = await serveRemote({ ...options,
        async authorize(credentials) {
          checkIdentity()
          const authorization = await authorize(credentials)
          checkIdentity()
          if (!authorization || typeof authorization.check !== 'function') throw new Error('Device authorization is unavailable')
          return { ...authorization, check() { checkIdentity(); authorization.check() } }
        },
        async request(method, payload, context) {
          context.check()
          if (typeof rt.botEndpoint !== 'function') throw new Error('The Native Bot channel is unavailable')
          const result = await installIdentityBoundary(rt).run(() => rt.botEndpoint(method, payload, context.signal, { id: context.connectionId, signal: context.connectionSignal, check: context.check }), context.check)
          context.check()
          return result
        },
      })
      if (disposed) { await opened.close(); throw new Error('Bot remote was disposed during startup') }
      server = opened
      return opened
    })().finally(() => { starting = undefined })
    return starting
  }
  rt.stopBotRemote = async () => {
    await starting?.catch(() => {})
    const previous = server
    server = undefined
    await previous?.close()
  }
  rt.ctx.effect(() => async () => { disposed = true; sync.dispose(); managed?.dispose(); await rt.stopBotRemote(); await files.dispose() })
}
