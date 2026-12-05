import { installTidy as installCore } from '../core/memory-tidy.js'

export function installTidy(rt, memory) {
  return installCore(rt, memory, {
    effect: (...args) => rt.ctx.effect(...args),
  })
}
