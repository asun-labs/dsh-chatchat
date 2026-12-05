// Modified by DSH ChatChat contributors. See MODIFICATIONS.md.
// Modifications Copyright (c) 2026 DSH ChatChat contributors.

import { install as installRoster } from '../core/roster.js'
import { migrateBrandNames } from './brand.js'

export function install(rt) {
  const { ctx } = rt
  return installRoster(rt, {
    hasWorkspace: id => !!ctx.workspaceRegistry.get(id),
    resolveWorkspace: path => ctx.workspaceRegistry.resolveByPath(path),
    createWorkspace: (...args) => ctx.workspaceRegistry.create(...args),
    createSession: options => ctx.sessionController.create(options),
    renameSession: (...args) => ctx.sessionTitle.rename(...args),
    archiveSession: (...args) => ctx.workspaceRegistry.archiveSession(...args),
    // Group relay needs direct tool calls even when DSH defaults to the PTC preset.
    async sessionPreset() {
      const presets = ctx.get?.('agentPresets')
      if (presets === undefined) return {}
      const standard = (await presets.list()).some(preset => preset.id === 'standard' && preset.broken === undefined)
      return standard ? { agentPreset: 'standard' } : {}
    },
    initializeWorkspace: () => ctx.get?.('workspaceController')?.initializeDefault?.(new AbortController().signal),
    migrateBrandNames: options => migrateBrandNames({
      workspace: ctx.workspaceRegistry?.get?.(rt.state.workspaceId), ...options,
    }),
  })
}
