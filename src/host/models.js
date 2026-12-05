import { install as installCore } from '../core/models.js'

export function install(rt) {
  const { ctx } = rt
  return installCore(rt, {
    // Cordis exposes FiberState only to TypeScript: LOADING=1, ACTIVE=2; uid survives unloading.
    isActive: () => !ctx.fiber || ctx.fiber.state === 1 || ctx.fiber.state === 2,
    listProviders: () => ctx.llm.listProviders(),
    listModels: provider => ctx.llm.listModels(provider),
    get resolveModelInfo() {
      return ctx.llm.resolveModelInfo == null ? ctx.llm.resolveModelInfo : (...args) => ctx.llm.resolveModelInfo(...args)
    },
    credentials: () => ctx.get?.('credentials'),
    defaultModelService: () => ctx.get?.('agentDefaultModel'),
    getAgent: id => ctx.get?.('agents')?.get?.(id),
    listAgents: () => ctx.get?.('agents')?.list?.() ?? [],
    resolveSession: id => ctx.sessionController.resolveAgent?.(id),
    selectModel: request => ctx.sessionController.selectModel(request),
    onAdaptersUpdated: listener => ctx.on?.('llm/adapters-updated', listener),
    onCredentialReferenceUpdated: listener => ctx.on?.('credentials/reference-updated', listener),
    onCredentialRecordUpdated: listener => ctx.on?.('credentials/record-updated', listener),
    onSettingsUpdated: listener => ctx.on?.('settings/document-updated', listener),
    onAgentCreated: listener => ctx.on?.('agent/created', listener),
    onInboxClaimed: listener => ctx.on?.('agent/inbox/claimed', listener),
    onPreStep: listener => ctx.on?.('agent/pre-step', listener),
  })
}
