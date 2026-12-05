import { install as installCore } from '../core/approvals.js'
import { installIdentityBoundary } from './identity-boundary.js'

export function install(rt) {
  const identity = installIdentityBoundary(rt)
  return installCore(rt, {
    onRequest: (...args) => rt.ctx.on('approval/request', ...args),
    captureIdentity: identity.capture,
    effect: setup => rt.ctx.effect(setup),
  })
}
