import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm'
import { install as installCore } from '../core/parts.js'
import { openTurnAt } from './btw.js'

export { cardText, questionReply, handoffReply, readReply, replyText, historyEntry, canonicalHeadings, viewCardText, viewReply } from '../core/parts.js'

export function install(rt) {
  const { ctx } = rt
  return installCore(rt, {
    BlockAssembler, createUserMessage,
    tokenMeter: () => ctx.get('tokenMeter'),
    resolveModelInfo: (...args) => ctx.llm.resolveModelInfo(...args),
    stream: options => ctx.llm.stream(options),
    compactionFor: agent => ctx.get('agentPresets')?.serviceFor(agent, 'compaction'),
    compaction: () => ctx.get('compaction'),
    effect: (...args) => ctx.effect(...args),
    info: (...args) => ctx.logger.info(...args),
    flushSession: session => ctx.sessions.flush(session),
    isUnloaded: () => ctx.fiber?.uid === null,
    archiveSession: (...args) => ctx.workspaceRegistry.archiveSession(...args),
    unarchiveSession: (...args) => ctx.workspaceRegistry.unarchiveSession(...args),
    workingDirectory: () => ctx.get?.('workingDirectory'),
    openTurnAt: (session, seq) => openTurnAt(ctx.get?.('sessionProjections'), session, seq),
    pageMessages: (...args) => ctx.sessionController.page(...args),
    onAgentCreated: listener => ctx.on('agent/created', listener),
    onPreStep: listener => ctx.on('agent/pre-step', listener),
    onAssemble: listener => ctx.on('system-prompt/assemble', listener),
    onRequestError: listener => ctx.on('agent/request-error', listener),
    onSessionStop: listener => ctx.on('workspace/session-stop', listener),
    onSessionActivity: listener => ctx.on('workspace/session-activity', listener),
    onStatus: listener => ctx.on('agent/status', listener),
    onStream: listener => ctx.on('llm/stream', listener),
  })
}
