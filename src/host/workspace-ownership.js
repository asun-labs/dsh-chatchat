import { createBotWorkspaceOwnership as createCore } from '../core/workspace-ownership.js'

export function createBotWorkspaceOwnership(rt) {
  return createCore(rt, { getWorkspace: id => rt.ctx.workspaceRegistry?.get(id) })
}
