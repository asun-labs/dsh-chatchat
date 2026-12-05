import { install as installCore } from '../core/agents.js'

export function install(rt) {
  const { ctx } = rt
  return installCore(rt, {
    getWorkspace: id => ctx.workspaceRegistry.get(id),
    createSession: request => ctx.sessionController.create(request),
    archiveSession: id => ctx.workspaceRegistry.archiveSession(id),
    renameSession: (...args) => ctx.sessionTitle.rename(...args),
  })
}
