import { installReview as installCore } from '../core/memory-review.js'

export function installReview(rt, memory) {
  return installCore(rt, memory, {
    effect: (...args) => rt.ctx.effect(...args),
    onStatus: handler => rt.ctx.on('agent/status', handler),
  })
}
