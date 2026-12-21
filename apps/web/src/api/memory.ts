import type { ApproveMemoryProposalInput, MemoryProposalDto } from '@atelier/shared'
import { requestJson } from './http.js'

export const memoryApi = {
  listMemoryProposals: (conversationId: string) =>
    requestJson<{ proposals: MemoryProposalDto[] }>(
      `/api/conversations/${encodeURIComponent(conversationId)}/memory-proposals`,
    ),
  approveMemoryProposal: (proposalId: string, input: ApproveMemoryProposalInput = {}) =>
    requestJson<MemoryProposalDto>(
      `/api/memory-proposals/${encodeURIComponent(proposalId)}/approve`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    ),
  rejectMemoryProposal: (proposalId: string) =>
    requestJson<MemoryProposalDto>(
      `/api/memory-proposals/${encodeURIComponent(proposalId)}/reject`,
      {
        method: 'POST',
      },
    ),
}
