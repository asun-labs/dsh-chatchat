import { boundContextSummary, createUserMessage } from '@deepseek-ai/dsh-llm'
import { install as installCore } from '../core/steer.js'

export function install(rt) {
  const { ctx } = rt
  return installCore(rt, {
    boundContextSummary, createUserMessage,
    getAgent: id => ctx.get('agents')?.get(id),
    get getTool() {
      return ctx.tools?.get == null ? ctx.tools?.get : (...args) => ctx.tools.get(...args)
    },
    agentTools: agent => agent.ctx?.tools,
    onSessionEvent: listener => ctx.on('session/event', listener),
    attachJobs: attach => {
      if (typeof ctx.inject === 'function') ctx.inject(['jobs'], attach)
      else if (ctx.get?.('jobs') !== undefined) attach({ jobs: ctx.get('jobs'), effect: (execute, label) => ctx.effect(execute, label) })
    },
  })
}
