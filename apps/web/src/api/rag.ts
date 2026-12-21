import type {
  RagSearchRequest,
  RagSearchResponse,
  RagStatusResponse,
  RagSyncProgress,
  RagSyncRequest,
} from '@atelier/shared'
import { requestJson } from './http.js'

export const ragApi = {
  getRagStatus: (signal?: AbortSignal): Promise<RagStatusResponse> =>
    requestJson<RagStatusResponse>('/api/rag/status', signal ? { signal } : undefined),

  searchRag: (req: RagSearchRequest, signal?: AbortSignal): Promise<RagSearchResponse> =>
    requestJson<RagSearchResponse>('/api/rag/search', {
      method: 'POST',
      body: JSON.stringify(req),
      ...(signal ? { signal } : {}),
    }),

  syncRag: (req: RagSyncRequest = {}, opts?: { wait?: boolean }): Promise<RagSyncProgress> =>
    requestJson<RagSyncProgress>(`/api/rag/sync${opts?.wait ? '?await=1' : ''}`, {
      method: 'POST',
      body: JSON.stringify(req),
    }),

  cancelRagSync: (): Promise<RagSyncProgress> =>
    requestJson<RagSyncProgress>('/api/rag/sync/cancel', { method: 'POST' }),
}
