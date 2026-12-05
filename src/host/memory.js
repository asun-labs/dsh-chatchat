import { BlockAssembler, HarnessError, createUserMessage } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { install as installCore } from '../core/memory.js'
import { output } from './tools.js'

export { MEMORY_LIMITS, addLink, cleanEntry, cleanTopic, formatEntry, insertEntry, looksLikeKey, looksSecret, matchEntries, parseAsk, parseMemory, parseReview, removeLink, reviewEntries, splitMeta, writtenIn } from '../core/memory.js'

export function install(rt) {
  const { ctx } = rt
  return installCore(rt, {
    BlockAssembler, HarnessError, createUserMessage, defineTool, output,
    effect: (...args) => ctx.effect(...args),
    registerPromptSection: section => ctx.systemPrompt.section(section),
    onPreStep: handler => ctx.on('agent/pre-step', handler),
    onStatus: handler => ctx.on('agent/status', handler),
    resolveModelInfo: (...args) => ctx.llm.resolveModelInfo(...args),
    stream: request => ctx.llm.stream(request),
  })
}
