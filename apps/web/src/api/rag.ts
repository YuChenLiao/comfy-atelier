import type {
  RagSearchRequest,
  RagSearchResponse,
  RagStatusResponse,
  RagSyncProgress,
  RagSyncRequest,
} from '@atelier/shared'

async function parseRagJson<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
  if (!res.ok) {
    const rawMsg = data?.message
    const message = Array.isArray(rawMsg)
      ? rawMsg.join('; ')
      : typeof rawMsg === 'string'
        ? rawMsg
        : `请求失败 (${res.status})`
    throw new Error(message)
  }
  return data as unknown as T
}

export const ragApi = {
  getRagStatus: async (signal?: AbortSignal): Promise<RagStatusResponse> =>
    parseRagJson<RagStatusResponse>(
      await fetch('/api/rag/status', signal ? { signal } : undefined),
    ),

  searchRag: async (req: RagSearchRequest, signal?: AbortSignal): Promise<RagSearchResponse> =>
    parseRagJson<RagSearchResponse>(
      await fetch('/api/rag/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req),
        ...(signal ? { signal } : {}),
      }),
    ),

  syncRag: async (req: RagSyncRequest = {}, opts?: { wait?: boolean }): Promise<RagSyncProgress> =>
    parseRagJson<RagSyncProgress>(
      await fetch(`/api/rag/sync${opts?.wait ? '?await=1' : ''}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req),
      }),
    ),

  cancelRagSync: async (): Promise<RagSyncProgress> =>
    parseRagJson<RagSyncProgress>(
      await fetch('/api/rag/sync/cancel', { method: 'POST' }),
    ),
}
