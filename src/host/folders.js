import { join } from 'node:path'
import { install as installCore } from '../core/folders.js'

export { within, dshHomeOf } from '../core/folders.js'

export function install(rt) {
  const { ctx } = rt
  return installCore(rt, {
    workspacePath: id => ctx.workspaceRegistry.get?.(id)?.path,
    defaultTeamFolder: () => rt.config.workspace ?? (process.env.SEAL_DOT_WORKSPACE?.trim() || join(rt.home, 'workspace')),
    dataRoots: () => [rt.dshHome, rt.home, process.env.SEAL_DOT_USER_DSH_HOME?.trim()].filter(Boolean),
    workingDirectory: session => ctx.get?.('workingDirectory')?.get?.(session),
    resolveWorkspace: path => ctx.workspaceRegistry.resolveByPath(path),
    createWorkspace: (path, title) => ctx.workspaceRegistry.create(path, title),
    listWorkspaces: () => ctx.workspaceRegistry.list?.() ?? [],
    sandboxPolicy: () => ctx.get?.('sandboxPolicy'),
    approval: () => ctx.get?.('approval'),
    directoryPicker: () => ctx.get?.('directoryPicker')?.capability(),
  })
}
