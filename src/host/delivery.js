import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { install as installCore } from '../core/delivery.js'

export function install(rt) {
  const { ctx } = rt
  return installCore(rt, {
    createUserMessage,
    onAgentCreated: handler => ctx.on('agent/created', handler),
    resolveSession: sessionId => ctx.sessionController.resolveAgent(sessionId),
    flushSession: session => ctx.sessions.flush(session),
    saveFile: request => ctx.get?.('attachments')?.saveFile(request),
    get readFileStream() {
      const attachments = ctx.get?.('attachments')
      return attachments === undefined ? undefined : (...args) => attachments.readFileStream(...args)
    },
  })
}
