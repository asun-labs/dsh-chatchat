// Modified by DSH ChatChat contributors. See MODIFICATIONS.md.
// Modifications Copyright (c) 2026 DSH ChatChat contributors.
import { carrierKeyOf } from '@deepseek-ai/dsh-scope'
import { install as installCore } from '../core/turns.js'
import { cleanText } from './diagnostics.js'
import { absoluteLinks } from './links.js'
import { reminderText } from './schedules.js'

export { BLOCKING_CODES, turnFailure, failureLine, answerSender, attachReference, writesToolCall, stripWrittenCalls, cutOffText, promisesWork } from '../core/turns.js'

export function install(rt) {
  const { ctx } = rt
  return installCore(rt, {
    absoluteLinks, reminderText,
    get listAgents() {
      const agents = ctx.get?.('agents')
      return agents?.list == null ? agents?.list : () => agents.list()
    },
    getAgent: id => ctx.get?.('agents')?.get?.(id),
    interruptSubagent: (...args) => ctx.get?.('subagents')?.interrupt?.(...args),
    onSubagentStart: listener => ctx.on('subagent/start', function (info) {
      return listener(info, carrierKeyOf(this)?.session?.id)
    }),
    onSubagentEnd: listener => ctx.on('subagent/end', listener),
    onSessionEvent: listener => ctx.on('session/event', listener),
    onToolResult: listener => ctx.on('tools/result', listener),
    watchPromptRejections: placeOf => watchPromptRejections(rt, placeOf),
  })
}

function watchPromptRejections(rt, placeOf) {
  const { ctx } = rt
  // DSH's prompt admission wraps any unexpected failure as 'session/agent-busy' and
  // keeps the real cause in details.reason, which the window never shows and the log
  // never saw (#424). For a Session this team owns, the reason is written to the
  // diagnostics and put into the error the user reads.
  const prompt = ctx.sessionController?.prompt
  if (typeof prompt === 'function') {
    const controller = ctx.sessionController
    const admitted = async function (request, ...rest) {
      try {
        await rt.assertSessionWriter(request?.sessionId)
        return await prompt.call(this, request, ...rest)
      } catch (error) {
        const id = request?.sessionId
        if (id === undefined || (rt.roomOf(id) === undefined && !rt.isBotSession(id))) throw error
        // The reason can name local paths or carry tokens, so the same cleaning the
        // diagnostics get applies before it reaches the client.
        const reason = typeof error?.details?.reason === 'string' && error.details.reason !== ''
          ? cleanText(error.details.reason, { redact: rt.redactSecrets })
          : undefined
        rt.noteFailure({
          source: 'prompt',
          text: `prompt rejected for ${placeOf(id)}${reason === undefined ? '' : `: ${reason}`}`,
          code: error?.code,
          where: placeOf(id),
          sessionId: id,
        })
        // The gateway passes a RemoteError's code and details on as they are, but
        // wraps a fresh plain Error as 'gateway/internal': the reason is written on
        // the rejection itself, keeping its identity.
        if (reason !== undefined) {
          error.message = `${error?.message ?? 'prompt rejected'} — ${reason}`
          error.details = { ...error.details, reason }
        }
        throw error
      }
    }
    ctx.effect(() => {
      controller.prompt = admitted
      return () => { if (controller.prompt === admitted) controller.prompt = prompt }
    }, 'seal-dot: prompt rejection reasons')
  }
}
