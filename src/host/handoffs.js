// Modified by DSH ChatChat contributors. See MODIFICATIONS.md.
// Modifications Copyright (c) 2026 DSH ChatChat contributors.

import { install as installCoreHandoffs } from '../core/handoffs.js'

export function install(rt) {
  return installCoreHandoffs(rt, { effect: rt.ctx?.effect?.bind(rt.ctx) })
}
