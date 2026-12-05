import { install as installCore } from '../core/prompt.js'

export function install(rt) {
  const { ctx } = rt
  return installCore(rt, {
    provideOwnership: ownership => ctx.provide('sealBotSessionOwnership', ownership),
    getWorkspace: id => ctx.workspaceRegistry?.get(id),
    effect: (...args) => ctx.effect(...args),
    registerPromptSection: section => ctx.systemPrompt.section(section),
  })
}
