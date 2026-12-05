// Modified by DSH ChatChat contributors. See MODIFICATIONS.md.
// Modifications Copyright (c) 2026 DSH ChatChat contributors.

// The live feed: a Server-Sent Events stream of what changes, for a window that draws
// the team itself (the desktop app) instead of polling.
//   revision  the team was saved: ask for `state` again
//   live      work changed without a new revision: ask for `state` again
//   message   a new entry of a Bot's own chat, as the `chat` endpoint returns it
//   stream    the reply a Bot is writing: a start, its text as it comes, an end
import { ROUTE } from './constants.js'

export const FEED_ROUTE = `${ROUTE}/feed`
// A comment line now and then keeps an idle connection open.
const KEEPALIVE_MS = 20_000
// Status changes come in bursts (a turn starts several Sessions); one notice covers them.
const LIVE_DELAY_MS = 150
// A window that stops reading is dropped once this many events wait for it; it
// reconnects and catches up from `hello`.
const MAX_QUEUED = 512

export function install(rt) {
  const { ctx, state } = rt
  const encoder = new TextEncoder()
  /** @type {Set<ReadableStreamDefaultController<Uint8Array>>} */
  const clients = new Set(), observers = new Set()
  const listening = () => clients.size > 0 || observers.size > 0
  let observedSince = null, streamBytes = 0
  const send = (controller, chunk) => {
    if ((controller.desiredSize ?? 0) < -MAX_QUEUED) {
      leave(controller)
      return
    }
    try { controller.enqueue(chunk) } catch { clients.delete(controller) }
  }
  const publish = (event, data) => {
    const chunk = encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    for (const controller of clients) send(controller, chunk)
    for (const listener of observers) {
      try { listener({ event, data }) } catch { rt.warn?.('Live feed observer failed') }
    }
  }

  const offSaved = rt.onSaved(() => {
    if (listening()) publish('revision', { revision: state.revision })
  })

  let liveTimer
  const live = () => {
    if (!listening() || liveTimer !== undefined) return
    liveTimer = setTimeout(() => {
      liveTimer = undefined
      publish('live', {})
    }, LIVE_DELAY_MS)
  }
  // 审批的打开和结束不一定伴随 Agent 状态或团队保存事件。
  const offApproval = rt.onApproval?.(kind => {
    if (kind === 'open' || kind === 'settled') live()
  })
  ctx.on('agent/status', ({ agent }) => {
    if (rt.selfOf(agent.id) !== undefined) live()
  })

  ctx.on('session/event', function liveFeedSessionEvent(session, event) {
    if (!listening()) return
    const botId = rt.chatOwners.get(session.id)
    if (botId === undefined) return
    for (const item of rt.displayItems(session.id, [event])) publish('message', { botId, sessionId: session.id, item })
    if (event.type === 'tool/call') live()
  })

  // Attempts being streamed, by id. A turn that answers another Bot is hidden from the
  // chat (turns.js marks it before the model is called), so its text is not streamed.
  const writing = new Map()
  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    if (frame.type === 'start') {
      const botId = rt.chatOwners.get(agent.id)
      if (!listening() || botId === undefined || (state.exchangeTurns[agent.id] ?? []).includes(frame.turn)) return
      writing.set(frame.attemptId, { botId, sessionId: agent.id, text: '', bytes: 0, partial: observers.size === 0 })
      publish('stream', { botId, sessionId: agent.id, attemptId: frame.attemptId, phase: 'start' })
      return
    }
    const target = writing.get(frame.attemptId)
    if (target === undefined) return
    const address = { botId: target.botId, sessionId: target.sessionId, attemptId: frame.attemptId }
    if (frame.type === 'chunk' && frame.chunk?.type === 'text-delta') {
      if (observers.size) {
        streamBytes -= target.bytes
        target.text += frame.chunk.text
        let bytes = Buffer.from(target.text)
        if (bytes.length > 65536) {
          let start = bytes.length - 65536
          while ((bytes[start] & 0xc0) === 0x80) start++
          bytes = bytes.subarray(start)
          // Keep a trailing UTF-16 half intact until the next delta completes it.
          target.text = target.text.slice(-bytes.toString('utf8').length); target.partial = true
        }
        target.bytes = bytes.length; streamBytes += target.bytes
        for (const entry of writing.values()) {
          if (streamBytes <= 2 * 1024 * 1024) break
          streamBytes -= entry.bytes; entry.text = ''; entry.bytes = 0; entry.partial = true
        }
      }
      publish('stream', { ...address, text: frame.chunk.text })
    } else if (frame.type === 'end') {
      streamBytes -= target.bytes; writing.delete(frame.attemptId)
      publish('stream', { ...address, phase: 'end' })
    }
  })

  // A Request built on a caller's signal only follows it while the Request is reachable;
  // once collected, its abort never fires and the feed stays open. Each open feed keeps
  // its Request until it leaves.
  const requests = new Map()
  const leave = (controller) => {
    clients.delete(controller)
    requests.delete(controller)
    if (!listening()) { writing.clear(); streamBytes = 0 }
    try { controller.close() } catch { /* already closed or errored */ }
  }

  rt.onFeed = listener => {
    if (!observers.size) {
      observedSince = Date.now(); streamBytes = 0
      for (const entry of writing.values()) { entry.text = ''; entry.bytes = 0; entry.partial = true }
    }
    observers.add(listener)
    return () => { observers.delete(listener); if (!listening()) { writing.clear(); streamBytes = 0 } }
  }
  // shortcut: only text observed after subscription is retained; full earlier text comes from native history.
  rt.feedSnapshot = () => ({ since: observedSince, coverage: 'since-subscribe', streams: [...writing].map(([attemptId, entry]) => ({ attemptId, botId: entry.botId, sessionId: entry.sessionId, text: entry.text, partial: entry.partial })) })
  for (const event of ['settings/document-updated', 'llm/adapters-updated', 'credentials/reference-updated', 'credentials/record-updated']) ctx.on(event, () => { if (observers.size) live() })

  ctx.effect(() => ctx.connection.fetch.register({
    path: FEED_ROUTE,
    methods: ['GET'],
    requestBody: 'buffered',
    fetch: async (request) => {
      let controller
      const body = new ReadableStream({
        start(own) {
          controller = own
          clients.add(own)
          send(own, encoder.encode(`event: hello\ndata: ${JSON.stringify({ revision: state.revision })}\n\n`))
        },
        cancel() { leave(controller) },
      })
      requests.set(controller, request)
      request.signal.addEventListener('abort', () => leave(controller), { once: true })
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' } })
    },
  }), 'seal-dot: live feed route')

  ctx.effect(() => {
    const keepalive = setInterval(() => {
      if (clients.size > 0) for (const controller of clients) send(controller, encoder.encode(': keepalive\n\n'))
    }, KEEPALIVE_MS)
    keepalive.unref?.()
    return () => {
      clearInterval(keepalive)
      clearTimeout(liveTimer)
      offSaved()
      offApproval?.()
      observers.clear(); writing.clear(); streamBytes = 0
      for (const controller of clients) leave(controller)
    }
  }, 'seal-dot: live feed')
}
