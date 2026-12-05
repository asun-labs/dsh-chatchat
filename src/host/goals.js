// Modified by DSH ChatChat contributors. See MODIFICATIONS.md.
// Modifications Copyright (c) 2026 DSH ChatChat contributors.

import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { install as installGoals } from '../core/goals.js'
import { output } from './tools.js'

export { TASK_LABEL, touchGoal, archiveGoal, draftGoal, startGoal, reviseGoal, taskGoal, passGoal, reworkGoal, completeGoal, pauseGoal, resumeGoal, stopGoal, markTasks } from '../core/goals.js'

export function install(rt) {
  return installGoals(rt, {
    createUserMessage, defineTool, output,
    flushSession: session => rt.ctx.sessions.flush(session),
  })
}
