import { projectToolSchema } from '@deepseek-ai/dsh-tools'

// DSH 0.3 returns executable definitions. Only expose their model-facing schemas.
export function toolSchemas(tools, agent) {
  if (typeof tools?.schemas === 'function') return tools.schemas(agent)
  if (typeof tools?.getAll !== 'function') return []
  return tools.getAll(agent).map(tool => projectToolSchema(tool, true))
}
