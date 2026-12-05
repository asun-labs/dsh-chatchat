import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

const refusal = (message, code = 'bot/draining') => Object.assign(new Error(message), { code })

export function install(rt) {
  const { ctx } = rt
  const scope = new AsyncLocalStorage()
  let phase = 'accepting', id, cancellation, finishing, active = 0, epoch = 0
  const check = expected => {
    if (phase !== 'draining' || expected !== id) throw refusal('This handover is no longer pending', 'bot/stale')
  }
  const resources = () => {
    const agents = ctx.get?.('agents')?.list?.() ?? []
    const owners = new Set(agents.map(agent => agent.id))
    for (const session of ctx.get?.('sessions')?.list?.() ?? []) owners.add(session.header?.id ?? session)
    const workspaces = ctx.get?.('workspaceRegistry')
    for (const workspace of workspaces?.list?.() ?? []) for (const sessionId of workspace.sessionIds) owners.add(sessionId)
    for (const sessionId of workspaces?.archivedSessionIds ?? []) owners.add(sessionId)
    owners.delete(undefined)
    const jobs = ctx.get?.('jobs'), terminals = ctx.get?.('terminals'), controller = ctx.get?.('terminalController')
    for (const [service, method] of [[jobs, 'list'], [terminals, 'hasOwnerActivity'], [controller, 'list']]) {
      if (service && typeof service[method] !== 'function') throw refusal('The native Host cannot inspect background resources', 'bot/unavailable')
    }
    const result = [...(rt.fileTransfers?.resources() ?? [])], seen = new Set()
    // An omitted caller lists only unowned jobs, not all jobs.
    if (jobs) for (const owner of [undefined, ...owners]) for (const job of jobs.list(owner)) {
      if (!seen.has(job.id) && ['running', 'stopping'].includes(job.status)) {
        seen.add(job.id); result.push({ kind: 'job', id: job.id, sessionId: job.owner ?? null })
      }
    }
    if (terminals) for (const agent of agents) if (terminals.hasOwnerActivity(agent)) result.push({ kind: 'agent-terminal', sessionId: agent.id })
    if (controller) for (const owner of owners) for (const terminal of controller.list(owner)) result.push({ kind: 'terminal', id: terminal.id, sessionId: owner })
    return result
  }
  const status = () => ({ phase, home: rt.home, id: id ?? null, admissions: active,
    resources: phase === 'draining' ? resources() : [],
    agents: phase === 'closed' ? 0 : (ctx.get?.('agents')?.list?.() ?? []).filter(agent => agent.status !== 'idle').length,
  })
  const admit = (continuation = false) => {
    if (phase === 'closing' || phase === 'closed' || phase === 'failed') throw refusal('The team Host is closing')
    if (scope.getStore()?.active) return
    if (phase !== 'accepting' && !continuation && !ctx.get?.('agents')?.currentInitiator?.()) throw refusal('The team Host is draining; try again after the mode switch or cancel the handover')
  }
  const run = async (operation, continuation = false) => {
    admit(continuation)
    if (scope.getStore()?.active) return operation()
    const boundary = { active: true }
    active++; epoch++
    try { return await scope.run(boundary, operation) }
    finally { boundary.active = false; active--; epoch++ }
  }
  const wait = async (promise, signal) => {
    signal.throwIfAborted()
    let abort
    const cancelled = new Promise((_, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
    })
    try { return await Promise.race([promise, cancelled]) }
    finally { signal.removeEventListener('abort', abort) }
  }
  const control = {
    protocolVersion: 1, status, run,
    begin() {
      if (rt.readOnly?.() !== undefined) throw refusal('A read-only team Host cannot transfer ownership', 'bot/read-only')
      if (phase === 'accepting') { resources(); id = randomUUID(); cancellation = new AbortController(); phase = 'draining' }
      else if (phase !== 'draining') throw refusal('The team Host is closing')
      return status()
    },
    resume(expected) {
      check(expected)
      cancellation.abort(refusal('The handover was cancelled', 'bot/drain-cancelled'))
      phase = 'accepting'; id = undefined; finishing = undefined
      return status()
    },
    finish(expected, close) {
      check(expected)
      if (typeof close !== 'function') throw new TypeError('A native Host closer is required')
      if (finishing) return finishing
      const signal = cancellation.signal
      finishing = (async () => {
        while (true) {
          signal.throwIfAborted()
          if (active || rt.roomProgress?.size || rt.roomWaiters?.size) { await wait(delay(20), signal); continue }
          if (resources().length) { await wait(delay(100), signal); continue }
          const agents = ctx.get?.('agents')?.list?.()
          if (!agents || agents.some(agent => typeof agent.whenIdle !== 'function')) throw refusal('The native Host cannot prove agent quiescence', 'bot/unavailable')
          await wait(Promise.all(agents.map(agent => agent.whenIdle())), signal)
          const before = epoch
          const sessions = ctx.get?.('sessions')
          if (!sessions || typeof sessions.list !== 'function' || typeof sessions.flush !== 'function' || typeof rt.flushState !== 'function') throw refusal('The native Host cannot prove durable state', 'bot/unavailable')
          const flushed = await wait(Promise.all(sessions.list().map(session => sessions.flush(session))), signal)
          if (flushed.some(value => value !== true)) throw refusal('Native session persistence did not acknowledge the handover', 'bot/unavailable')
          await wait(rt.flushState(), signal)
          if (rt.readOnly?.() !== undefined) throw refusal('The team Host no longer owns its state', 'bot/read-only')
          const current = ctx.get('agents').list()
          if (resources().length || active || epoch !== before || current.length !== agents.length || current.some((agent, index) => agent !== agents[index] || agent.status !== 'idle') || rt.roomProgress?.size || rt.roomWaiters?.size) continue
          // No await between the last check and native lifecycle shutdown.
          phase = 'closing'
          try { await close(); await rt.flushState(); phase = 'closed'; return status() }
          catch (error) { phase = 'failed'; throw error }
        }
      })()
      // A failed flush keeps admissions closed, but allows an explicit retry.
      const pending = finishing
      void pending.catch(() => { if (finishing === pending && phase === 'draining') finishing = undefined })
      return pending
    },
  }
  rt.handover = control
  for (const name of ['createBot', 'duplicateBot', 'createRoom', 'sendUser']) wrap(rt, name, false)
  for (const name of ['prompt', 'create', 'fork', 'resolveAgent']) wrap(ctx.sessionController, name, name !== 'prompt')
  ctx.inject?.(['jobs'], sub => {
    const jobs = sub.get('jobs'), original = jobs.start
    if (typeof original !== 'function') return
    const wrapped = function (...args) {
      admit()
      epoch++
      return original.apply(this, args)
    }
    sub.effect(() => {
      jobs.start = wrapped
      return () => { if (jobs.start === wrapped) jobs.start = original }
    }, 'chatchat: native Job handover admission')
  })
  for (const [service, methods] of [['terminals', ['spawn']], ['terminalController', ['create', 'openForAgent']]]) {
    ctx.inject?.([service], sub => { for (const method of methods) wrap(sub.get(service), method, false, sub) })
  }
  function wrap(target, name, continuation, owner = ctx) {
    const original = target?.[name]
    if (typeof original !== 'function') return
    const wrapped = function (...args) {
      const allowed = continuation && (name === 'resolveAgent' || !this?.ctx?.invocation)
      return run(() => original.apply(this, args), allowed)
    }
    owner.effect(() => {
      target[name] = wrapped
      return () => { if (target[name] === wrapped) target[name] = original }
    }, `chatchat: ${name} handover admission`)
  }
  ctx.on?.('session/event', () => { epoch++ })
  const off = rt.onSaved?.(() => { epoch++ })
  ctx.effect(() => () => {
    off?.()
    if (phase !== 'closing' && phase !== 'closed') {
      phase = 'closed'
      cancellation?.abort(refusal('The team Host stopped', 'bot/drain-cancelled'))
    }
  }, 'chatchat: handover lifetime')
  ctx.provide?.('chatchatHandover', control)
}
