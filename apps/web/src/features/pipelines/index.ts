import type { PipelineRunDto, ToolResultPart } from '@atelier/shared'

export { PipelineCard } from './PipelineCard.js'

export function parsePipelineToolResult(
  part: ToolResultPart,
): { pipelineId: string; snapshot?: PipelineRunDto } | null {
  if (part.name !== 'atelier_start_pipeline' || part.isError || !part.result || typeof part.result !== 'object') {
    return null
  }
  const bag = part.result as { ok?: unknown; pipelineId?: unknown; pipeline?: PipelineRunDto }
  if (bag.ok !== true) return null
  const pipelineId = typeof bag.pipelineId === 'string' && bag.pipelineId.trim()
    ? bag.pipelineId.trim()
    : typeof bag.pipeline?.id === 'string'
      ? bag.pipeline.id
      : ''
  if (!pipelineId) return null
  return {
    pipelineId,
    ...(bag.pipeline ? { snapshot: bag.pipeline } : {}),
  }
}
