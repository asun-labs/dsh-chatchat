import { defineTool } from '@deepseek-ai/dsh-tools'
import { install as installCore } from '../core/tools.js'

export { output, GROUP_REF } from '../core/tools.js'

export function install(rt) {
  const { ctx } = rt
  return installCore(rt, {
    defineTool,
    listAgents: () => ctx.get?.('agents')?.list?.() ?? [],
    effect: (...args) => ctx.effect(...args),
    agentTools: agent => agent?.ctx?.tools,
    agentAssemble: agent => typeof agent.ctx?.on === 'function' ? listener => agent.ctx.on('system-prompt/assemble', listener) : undefined,
    get schemas() {
      return ctx.tools?.schemas == null ? ctx.tools?.schemas : agent => ctx.tools.schemas(agent)
    },
    guardTools: listener => ctx.tools.guard(listener),
    onToolExecute: listener => ctx.on('tools/execute', listener),
    onToolsChanged: listener => ctx.on('tools/change', listener),
    onAgentCreated: listener => ctx.on('agent/created', listener),
    onAssemble: listener => ctx.on('system-prompt/assemble', listener),
    onSessionEvent: listener => ctx.on('session/event', listener),
    attachGoals: attach => {
      if (typeof ctx.inject === 'function') ctx.inject(['goals'], attach)
      else if (ctx.get?.('goals') !== undefined) attach({ goals: ctx.get('goals'), effect: (execute, label) => ctx.effect(execute, label) })
    },
  })
}
