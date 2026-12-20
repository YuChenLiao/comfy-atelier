import type {
  ActiveTurnInfo,
  AssetAspectFilter,
  AssetInspectResult,
  AssetItemDto,
  AssetKind,
  AssetListResponse,
  ConversationDto,
  CreateConversationInput,
  DiscoverModelsInput,
  DiscoverModelsResult,
  GenerationRunDto,
  LlmProviderId,
  MessageDto,
  ModelInfo,
  PublicSettings,
  RunStatusDto,
  UploadedMediaDto,
  UpdateConversationInput,
  UpdateSettingsInput,
  WorkbenchStatusDto,
} from '@atelier/shared'

export class ApiError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(init?.headers ?? {}),
    },
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new ApiError(res.status, text || `HTTP ${res.status}`)
  }
  return (await res.json()) as T
}

export const api = {
  getSettings: () => requestJson<PublicSettings>('/api/settings'),
  updateSettings: (input: UpdateSettingsInput) =>
    requestJson<PublicSettings>('/api/settings', { method: 'PUT', body: JSON.stringify(input) }),

  listModels: (provider?: LlmProviderId) =>
    requestJson<{ models: ModelInfo[] }>(provider ? `/api/models?provider=${provider}` : '/api/models'),
  discoverModels: (input: DiscoverModelsInput, signal?: AbortSignal) =>
    requestJson<DiscoverModelsResult>('/api/models/discover', {
      method: 'POST',
      body: JSON.stringify(input),
      ...(signal ? { signal } : {}),
    }),

  getWorkbenchStatus: () => requestJson<WorkbenchStatusDto>('/api/workbench/status'),

  listConversations: () => requestJson<{ conversations: ConversationDto[] }>('/api/conversations'),
  createConversation: (input: CreateConversationInput = {}) =>
    requestJson<ConversationDto>('/api/conversations', { method: 'POST', body: JSON.stringify(input) }),
  getConversation: (id: string, signal?: AbortSignal) =>
    requestJson<{
      conversation: ConversationDto
      messages: MessageDto[]
      runs: GenerationRunDto[]
      activeTurn?: ActiveTurnInfo | null
    }>(
      `/api/conversations/${encodeURIComponent(id)}`,
      signal ? { signal } : undefined,
    ),
  abortConversationTurn: (id: string) =>
    requestJson<{ ok: true; aborted: boolean }>(`/api/conversations/${encodeURIComponent(id)}/abort`, {
      method: 'POST',
    }),
  conversationEventsUrl: (id: string) => `/api/conversations/${encodeURIComponent(id)}/events`,
  updateConversation: (id: string, input: UpdateConversationInput) =>
    requestJson<ConversationDto>(`/api/conversations/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),
  deleteConversation: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  getRunStatus: (promptId: string, signal?: AbortSignal) =>
    requestJson<RunStatusDto>(
      `/api/runs/${encodeURIComponent(promptId)}/status`,
      signal ? { signal } : undefined,
    ),
  recheckRun: (promptId: string) =>
    requestJson<RunStatusDto>(`/api/runs/${encodeURIComponent(promptId)}/recheck`, {
      method: 'POST',
    }),
  cancelRun: (promptId: string) =>
    requestJson<RunStatusDto>(`/api/runs/${encodeURIComponent(promptId)}/cancel`, {
      method: 'POST',
    }),
  rerunRun: (promptId: string, artifactPath?: string) =>
    requestJson<GenerationRunDto>(`/api/runs/${encodeURIComponent(promptId)}/rerun`, {
      method: 'POST',
      body: JSON.stringify(artifactPath ? { artifactPath } : {}),
    }),
  toggleStar: (promptId: string, starred?: boolean) =>
    requestJson<GenerationRunDto>(`/api/runs/${encodeURIComponent(promptId)}/star`, {
      method: 'POST',
      body: JSON.stringify(starred === undefined ? {} : { starred }),
    }),

  uploadMedia: async (file: File) => {
    const form = new FormData()
    form.append('file', file)
    return requestJson<UploadedMediaDto>('/api/media/upload', {
      method: 'POST',
      body: form,
    })
  },

  mediaUrl: (filePath: string) => `/api/media/file?path=${encodeURIComponent(filePath)}`,
  previewUrl: (promptId: string, seq?: number) =>
    `/api/runs/${encodeURIComponent(promptId)}/preview${seq !== undefined ? `?seq=${seq}` : ''}`,

  listAssets: (params: {
    q?: string
    workflow?: string
    checkpoint?: string
    aspect?: AssetAspectFilter
    favorite?: boolean
    kind?: AssetKind
    offset?: number
    limit?: number
  } = {}) => {
    const qs = new URLSearchParams()
    if (params.q) qs.set('q', params.q)
    if (params.workflow) qs.set('workflow', params.workflow)
    if (params.checkpoint) qs.set('checkpoint', params.checkpoint)
    if (params.aspect) qs.set('aspect', params.aspect)
    if (params.favorite) qs.set('favorite', '1')
    if (params.kind) qs.set('kind', params.kind)
    if (params.offset) qs.set('offset', String(params.offset))
    if (params.limit) qs.set('limit', String(params.limit))
    const suffix = qs.toString()
    return requestJson<AssetListResponse>(`/api/assets${suffix ? `?${suffix}` : ''}`)
  },
  listTrashAssets: (offset = 0, limit = 60) =>
    requestJson<{ items: AssetItemDto[]; total: number }>(`/api/assets/trash?offset=${offset}&limit=${limit}`),
  listAssetsByPromptId: (promptId: string) =>
    requestJson<{ items: AssetItemDto[] }>(`/api/assets/by-prompt/${encodeURIComponent(promptId)}`),
  inspectAsset: (id: string) =>
    requestJson<AssetInspectResult>(`/api/assets/${encodeURIComponent(id)}`),
  toggleAssetFavorite: (id: string, favorite?: boolean) =>
    requestJson<AssetItemDto>(`/api/assets/${encodeURIComponent(id)}/favorite`, {
      method: 'POST',
      body: JSON.stringify(favorite === undefined ? {} : { favorite }),
    }),
  trashAsset: (id: string) =>
    requestJson<{ trashed: number }>(`/api/assets/${encodeURIComponent(id)}/trash`, { method: 'POST' }),
  trashAssetsBatch: (ids: string[]) =>
    requestJson<{ trashed: number }>('/api/assets/trash/batch', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    }),
  restoreAsset: (id: string) =>
    requestJson<AssetItemDto>(`/api/assets/${encodeURIComponent(id)}/restore`, { method: 'POST' }),
  deleteAssetPermanent: (id: string) =>
    requestJson<{ ok: true }>(`/api/assets/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  emptyAssetTrash: () =>
    requestJson<{ deleted: number }>('/api/assets/trash', { method: 'DELETE' }),
  rerunAsset: (id: string, conversationId?: string) =>
    requestJson<{ run: GenerationRunDto; conversationId: string; createdConversation: boolean }>(
      `/api/assets/${encodeURIComponent(id)}/rerun`,
      {
        method: 'POST',
        body: JSON.stringify(conversationId ? { conversationId } : {}),
      },
    ),
  assetThumbUrl: (id: string) => `/api/assets/${encodeURIComponent(id)}/thumb`,
  assetWorkflowUrl: (id: string) => `/api/assets/${encodeURIComponent(id)}/workflow`,
}
