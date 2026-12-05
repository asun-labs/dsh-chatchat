import { symbols } from '@deepseek-ai/cordis'
import { installIdentityBoundary as installCoreIdentityBoundary } from '../core/identity-boundary.js'

export { assertRequestIdentity, captureIdentityGuard } from '../core/identity-boundary.js'

// Compare provider identity only; method calls keep Cordis caller/lifecycle tracing.
export const serviceIdentity = service => service?.[symbols.original] ?? service

export function installIdentityBoundary(rt) {
  if (rt.identityBoundary) return rt.identityBoundary
  const serviceName = rt.config?.identityService ?? 'dshChatchatIdentity', ports = new WeakMap()
  return installCoreIdentityBoundary(rt, () => {
    const service = rt.ctx.get?.(serviceName) ?? rt.ctx[serviceName]
    if (!service) return service
    const provider = serviceIdentity(service)
    if (!ports.has(provider)) ports.set(provider, { getSession: () => service.getSession() })
    return ports.get(provider)
  })
}
