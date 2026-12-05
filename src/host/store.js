// Modified by DSH ChatChat contributors. See MODIFICATIONS.md.
// Modifications Copyright (c) 2026 DSH ChatChat contributors.

import { install as installCoreStore } from '../core/store.js'

export { own, migrateLocalRoutes } from '../core/store.js'

export function install(rt) {
  const { ctx } = rt
  return installCoreStore(rt, {
    effect: (...args) => ctx.effect(...args),
    onPreStep: listener => ctx.on?.('agent/pre-step', listener),
    get sessions() {
      const registry = ctx.workspaceRegistry
      if (!registry) return undefined
      return {
        get archivedSessionIds() { return registry.archivedSessionIds },
        unarchiveSession: typeof registry.unarchiveSession === 'function' ? id => registry.unarchiveSession(id) : undefined,
        archiveSession: (...args) => registry.archiveSession(...args),
      }
    },
  })
}
