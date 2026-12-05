import { install as installCore } from '../core/group-log.js'

export function install(rt) {
  return installCore(rt, { effect: (...args) => rt.ctx.effect(...args) })
}
