import type {
  GenerationRunDto,
  MemoryProposalDto,
  MessageDto,
  PipelineRunDto,
  RunStatusDto,
} from '@atelier/shared'

export function appendUniqueMessage(prev: MessageDto[], msg: MessageDto): MessageDto[] {
  return prev.some(m => m.id === msg.id) ? prev : [...prev, msg]
}

export function mergeRunStatus(prev: Map<string, GenerationRunDto>, run: RunStatusDto): Map<string, GenerationRunDto> {
  const existing = prev.get(run.promptId)
  if (!existing) return prev
  const next = new Map(prev)
  next.set(run.promptId, {
    ...existing,
    state: run.state,
    ...(run.artifacts && run.artifacts.length > 0 ? { artifacts: run.artifacts } : {}),
    ...(run.error !== undefined ? { error: run.error } : {}),
    ...(run.starred !== undefined ? { starred: run.starred } : {}),
  })
  return next
}

export function upsertPipeline(prev: PipelineRunDto[], nextItem: PipelineRunDto): PipelineRunDto[] {
  const idx = prev.findIndex(p => p.id === nextItem.id)
  if (idx < 0) return [nextItem, ...prev]
  const copy = [...prev]
  copy[idx] = nextItem
  return copy
}

export function upsertMemoryProposal(prev: MemoryProposalDto[], nextItem: MemoryProposalDto): MemoryProposalDto[] {
  const idx = prev.findIndex(p => p.id === nextItem.id)
  if (idx < 0) return [nextItem, ...prev]
  const copy = [...prev]
  copy[idx] = nextItem
  return copy
}

export function extractPipelineFromToolResult(
  name: string,
  result: unknown,
  expectedConversationId: string,
): PipelineRunDto | null {
  if (name !== 'atelier_start_pipeline' && name !== 'atelier_cancel_pipeline') return null
  if (!result || typeof result !== 'object') return null
  const p = (result as { pipeline?: PipelineRunDto }).pipeline
  return p && p.conversationId === expectedConversationId ? p : null
}

export function extractMemoryProposalFromToolResult(
  name: string,
  result: unknown,
  expectedConversationId: string,
): MemoryProposalDto | null {
  if (name !== 'atelier_propose_memory_update') return null
  if (!result || typeof result !== 'object') return null
  const mp = (result as { proposal?: MemoryProposalDto }).proposal
  return mp && mp.conversationId === expectedConversationId ? mp : null
}
