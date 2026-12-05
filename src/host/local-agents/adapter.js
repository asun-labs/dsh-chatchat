// Modified by DSH ChatChat contributors. See MODIFICATIONS.md.
// Modifications Copyright (c) 2026 DSH ChatChat contributors.

import { LlmAdapter, LlmError } from '@deepseek-ai/dsh-llm'
import { createLocalAgentAdapter } from '../../core/local-agents/adapter.js'
import { createWorkerAgentAdapter } from '../../core/runtime/adapter.js'

export { DEFAULT_CONTEXT_WINDOW } from '../../core/local-agents/adapter.js'

export const LocalAgentAdapter = createLocalAgentAdapter(LlmAdapter, LlmError)
export const WorkerAgentAdapter = createWorkerAgentAdapter(LlmAdapter, LlmError)
