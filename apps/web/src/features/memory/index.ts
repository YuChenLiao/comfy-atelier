import type { MemoryProposalDto, ToolResultPart } from '@atelier/shared'

export { MemoryProposalCard } from './MemoryProposalCard.js'

export function parseMemoryProposalToolResult(
  part: ToolResultPart,
): { proposalId: string; snapshot?: MemoryProposalDto } | null {
  if (
    part.name !== 'atelier_propose_memory_update'
    || part.isError
    || !part.result
    || typeof part.result !== 'object'
  ) {
    return null
  }
  const bag = part.result as { ok?: unknown; proposalId?: unknown; proposal?: MemoryProposalDto }
  if (bag.ok !== true) return null
  const proposalId = typeof bag.proposalId === 'string' && bag.proposalId.trim()
    ? bag.proposalId.trim()
    : typeof bag.proposal?.id === 'string'
      ? bag.proposal.id
      : ''
  if (!proposalId) return null
  return {
    proposalId,
    ...(bag.proposal ? { snapshot: bag.proposal } : {}),
  }
}
