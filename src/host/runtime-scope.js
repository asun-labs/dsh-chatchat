import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { serviceIdentity } from './identity-boundary.js'
import { LlmError } from '@deepseek-ai/dsh-llm'

export function runtimeScope(rt, directory) {
  const base = join(rt.home, 'runtime', directory)
  if (rt.config?.integrated !== true) return { home: base }
  const identity = () => {
    const name = rt.config.identityService ?? 'dshChatchatIdentity'
    return rt.ctx.get?.(name) ?? rt.ctx[name]
  }
  const service = identity(), initial = service?.getSession()
  if (!initial?.accountId || initial.epoch === undefined) throw new LlmError('请先登录，再使用 Bot。', 'bot/authentication-required')
  const { accountId, epoch } = initial
  const scope = createHash('sha256').update(JSON.stringify([accountId, epoch])).digest('hex')
  return { home: join(base, scope), check() {
    const current = service.getSession()
    if (serviceIdentity(identity()) !== serviceIdentity(service) || current?.accountId !== accountId || current?.epoch !== epoch) throw new LlmError('登录状态已变化，请登录后重试。', 'bot/identity-changed')
  } }
}
