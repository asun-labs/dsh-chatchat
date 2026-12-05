import { createTerminalBridge } from '../core/runtime/terminal-bridge.js'
import { runtimeScope } from './runtime-scope.js'
import { assertRequestIdentity } from './identity-boundary.js'

export function install(rt) {
  let stopped = false
  const owned = id => rt.botOf(rt.selfOf(id)) || rt.roomOf(id) || rt.roomOf(rt.pastOwners.get(id)?.roomId)
  const bridge = createTerminalBridge({ authorize: async (sessionId, write) => {
    await rt.load()
    assertRequestIdentity()
    const scope = runtimeScope(rt, 'terminal')
    const check = mutation => {
      if (stopped) throw new Error('Terminal host is closed')
      scope.check?.()
      assertRequestIdentity()
      if (!owned(sessionId)) throw Object.assign(new Error('This conversation no longer belongs to the Bot team'), { code: 'bot/not-found' })
      if (mutation && rt.readOnly() !== undefined) throw Object.assign(new Error(rt.readOnly()), { code: 'bot/read-only' })
    }
    check(write)
    const session = rt.ctx.sessions.get(sessionId) ?? { id: sessionId }
    return {
      home: scope.home, cwd: rt.sessionFolder(session), check,
      shell: process.platform === 'win32' ? { file: process.env.ComSpec, args: ['/d'] } : { file: process.env.SHELL || '/bin/sh', args: [] },
    }
  } })
  rt.terminalEndpoint = bridge.handle
  rt.ctx.effect(() => () => { stopped = true; bridge.dispose() }, 'chatchat: terminal views')
}
