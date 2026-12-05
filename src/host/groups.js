// Modified by DSH ChatChat contributors. See MODIFICATIONS.md.
// Modifications Copyright (c) 2026 DSH ChatChat contributors.

import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { install as installGroups } from '../core/groups.js'
import { GROUP_REF, output } from './tools.js'
import { failureLine } from './turns.js'

export { isIdleRelayText, lineText, stripOwnName, isPass, mentionsIn, referenceNote } from '../core/groups.js'

export function install(rt) {
  const { ctx } = rt
  return installGroups(rt, {
    createUserMessage, defineTool, GROUP_REF, output, failureLine,
    archiveSession: (...args) => ctx.workspaceRegistry.archiveSession(...args),
    flushSession: session => ctx.sessions.flush(session),
    effect: (...args) => ctx.effect(...args),
    onStream: listener => ctx.on('llm/stream', listener),
  })
}
