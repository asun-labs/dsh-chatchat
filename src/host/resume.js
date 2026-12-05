// Modified by DSH ChatChat contributors. See MODIFICATIONS.md.
// Modifications Copyright (c) 2026 DSH ChatChat contributors.

import { install as installResume } from '../core/resume.js'
import { answerSender, cutOffText, failureLine, turnFailure } from './turns.js'

export { RESUME_DELAY_MS, resumeText, turnsOf, turnOf, answeredIn } from '../core/resume.js'

export function install(rt) {
  const { ctx } = rt
  return installResume(rt, {
    answerSender, cutOffText, failureLine, turnFailure,
    onDiscard: listener => ctx.on('agent/inbox/discarded', listener),
    onClaim: listener => ctx.on('agent/inbox/claimed', ({ agent, message, turn }) => listener(String(agent.id), message, turn)),
    onSessionEvent: listener => ctx.on('session/event', listener),
    get inspectSession() {
      const query = ctx.get?.('sessionQuery')
      if (typeof query?.observeSession === 'function') return async (id, signal) => {
        const observation = await query.observeSession(id, { signal, projectionMode: 'none' })
        try { return { events: [...observation.events] } }
        finally { observation[Symbol.dispose]() }
      }
      return typeof ctx.sessionController?.inspect === 'function' ? ctx.sessionController.inspect.bind(ctx.sessionController) : undefined
    },
    effect: (...args) => ctx.effect(...args),
  })
}
