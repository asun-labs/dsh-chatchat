import { install as installCore } from '../core/permissions.js'

export function install(rt) {
  return installCore(rt, { permissionPresets: () => rt.ctx.get?.('permissionPresets') })
}
