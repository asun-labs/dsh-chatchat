import { install as installCore } from '../core/privacy.js'

export function install(rt) {
  const { ctx } = rt
  return installCore(rt, {
    dataRoots: () => [rt.dshHome, rt.home, process.env.SEAL_DOT_USER_DSH_HOME?.trim()].filter(Boolean),
    approval: () => ctx.get?.('approval'),
    onToolExecute: listener => ctx.on('tools/execute', listener),
  })
}
