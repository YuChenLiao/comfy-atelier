import type {
  ActiveTurnInfo,
  AssetAspectFilter,
  AssetInspectResult,
  AssetItemDto,
  AssetKind,
  AssetListResponse,
  CompactConversationResult,
  ConversationDto,
  CreateConversationInput,
  DirectRunInput,
  DirectRunResult,
  DiscoverModelsInput,
  DiscoverModelsResult,
  ForkConversationInput,
  GenerationLineageResponse,
  GenerationRunDto,
  InteractionOutcome,
  InteractionResponsePayload,
  LlmProviderId,
  MaterialCollectionHitDto,
  MaterialHitDto,
  MaterialImportResult,
  MaterialPackManifestDto,
  MaterialRole,
  MaterialSearchResponse,
  MemoryProposalDto,
  MessageDto,
  ModelInfo,
  PendingInteractionDto,
  PipelineRunDto,
  PublicSettings,
  RunStatusDto,
  UploadedMediaDto,
  UpdateConversationInput,
  UpdateSettingsInput,
  UsageDashboardResponse,
  WorkbenchStatusDto,
} from '@atelier/shared'

import { computeApi } from './compute.js'
import { ApiError, requestJson } from './http.js'
import { jobsApi } from './jobs.js'
import { memoryApi } from './memory.js'
import { pipelinesApi } from './pipelines.js'
import { promptsApi } from './prompts.js'
import { ragApi } from './rag.js'
import { workflowApi, WorkflowExistsError } from './workflows.js'

export { ApiError, WorkflowExistsError }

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
      pipelines?: PipelineRunDto[]
      memoryProposals?: MemoryProposalDto[]
      activeTurn?: ActiveTurnInfo | null
      pendingInteraction?: PendingInteractionDto | null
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
  forkConversation: (id: string, input: ForkConversationInput) =>
    requestJson<ConversationDto>(`/api/conversations/${encodeURIComponent(id)}/fork`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  compactConversation: (id: string) =>
    requestJson<CompactConversationResult>(`/api/conversations/${encodeURIComponent(id)}/compact`, {
      method: 'POST',
    }),
  respondInteraction: (conversationId: string, interactionId: string, payload: InteractionResponsePayload) =>
    requestJson<{ ok: true; interactionId: string; outcome: InteractionOutcome }>(
      `/api/conversations/${encodeURIComponent(conversationId)}/interactions/${encodeURIComponent(interactionId)}/respond`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),
  getSessionPermissions: (conversationId: string, signal?: AbortSignal) =>
    requestJson<{ scopes: string[] }>(
      `/api/conversations/${encodeURIComponent(conversationId)}/permissions/session`,
      signal ? { signal } : undefined,
    ),
  clearSessionPermissions: (conversationId: string) =>
    requestJson<{ ok: true; cleared: number }>(
      `/api/conversations/${encodeURIComponent(conversationId)}/permissions/session`,
      { method: 'DELETE' },
    ),

  getRunStatus: (promptId: string, signal?: AbortSignal) =>
    requestJson<RunStatusDto>(
      `/api/runs/${encodeURIComponent(promptId)}/status`,
      signal ? { signal } : undefined,
    ),
  getRunLineage: (promptId: string, signal?: AbortSignal) =>
    requestJson<GenerationLineageResponse>(
      `/api/runs/${encodeURIComponent(promptId)}/lineage`,
      signal ? { signal } : undefined,
    ),
  getAssetLineage: (assetId: string, signal?: AbortSignal) =>
    requestJson<GenerationLineageResponse>(
      `/api/assets/${encodeURIComponent(assetId)}/lineage`,
      signal ? { signal } : undefined,
    ),
  getUsageAnalytics: (days = 14, signal?: AbortSignal) =>
    requestJson<UsageDashboardResponse>(
      `/api/analytics/usage?days=${encodeURIComponent(String(days))}`,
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
  submitDirectRun: (input: DirectRunInput) =>
    requestJson<DirectRunResult>('/api/runs/direct', {
      method: 'POST',
      body: JSON.stringify(input),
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
  favoriteAssetsBatch: (ids: string[], favorite: boolean) =>
    requestJson<{ updated: number; favorite: boolean }>('/api/assets/favorite/batch', {
      method: 'POST',
      body: JSON.stringify({ ids, favorite }),
    }),
  exportAssetsZip: async (
    ids: string[],
    stripMetadata: boolean,
    signal?: AbortSignal,
  ): Promise<{ blob: Blob; filename: string; exportedCount: number }> => {
    const res = await fetch('/api/assets/export-zip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids, stripMetadata }),
      ...(signal ? { signal } : {}),
    })
    if (!res.ok) {
      let msg = `打包下载失败 (${res.status})`
      try {
        const errBody = (await res.json()) as { message?: string | string[] }
        if (typeof errBody.message === 'string' && errBody.message) msg = errBody.message
        else if (Array.isArray(errBody.message) && errBody.message.length > 0) msg = errBody.message.join('; ')
      } catch {
        // ignore non-json body
      }
      throw new ApiError(res.status, msg)
    }
    const blob = await res.blob()
    const disposition = res.headers.get('Content-Disposition') ?? ''
    const match = /filename="?([^";\r\n]+)"?/i.exec(disposition)
    const filename = match?.[1] || 'atelier-assets.zip'
    const exportedCount = Number.parseInt(res.headers.get('X-Atelier-Exported-Count') ?? '', 10) || ids.length
    return { blob, filename, exportedCount }
  },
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

  listMaterialPacks: () => requestJson<{ packs: MaterialPackManifestDto[] }>('/api/materials/packs'),
  searchMaterials: (params: {
    pack?: string
    q?: string
    role?: MaterialRole | ''
    category?: string
    subcategory?: string
    safe?: boolean
    limit?: number
    offset?: number
  } = {}) => {
    const qs = new URLSearchParams()
    if (params.pack) qs.set('pack', params.pack)
    if (params.q) qs.set('q', params.q)
    if (params.role) qs.set('role', params.role)
    if (params.category) qs.set('category', params.category)
    if (params.subcategory) qs.set('subcategory', params.subcategory)
    if (params.safe) qs.set('safe', '1')
    if (params.limit) qs.set('limit', String(params.limit))
    if (params.offset) qs.set('offset', String(params.offset))
    const suffix = qs.toString()
    return requestJson<MaterialSearchResponse>(`/api/materials/search${suffix ? `?${suffix}` : ''}`)
  },
  getMaterialEntry: (ref: string) =>
    requestJson<{ entry: MaterialHitDto }>(`/api/materials/entry?ref=${encodeURIComponent(ref)}`),
  getMaterialCollection: (ref: string) =>
    requestJson<{ collection: MaterialCollectionHitDto }>(`/api/materials/collection?ref=${encodeURIComponent(ref)}`),
  listMaterialCollections: (params: { pack?: string; q?: string; limit?: number; offset?: number } = {}) => {
    const qs = new URLSearchParams()
    if (params.pack) qs.set('pack', params.pack)
    if (params.q) qs.set('q', params.q)
    if (params.limit) qs.set('limit', String(params.limit))
    if (params.offset) qs.set('offset', String(params.offset))
    const suffix = qs.toString()
    return requestJson<{ items: MaterialCollectionHitDto[]; total: number }>(
      `/api/materials/collections${suffix ? `?${suffix}` : ''}`,
    )
  },
  createPersonalMaterial: (metadata: Record<string, unknown>, files: File[] = []) => {
    const form = new FormData()
    form.append('metadata', JSON.stringify(metadata))
    for (const file of files) form.append('files', file)
    return requestJson<{ entry: MaterialHitDto; note?: string }>('/api/materials/personal/entries', {
      method: 'POST',
      body: form,
    })
  },
  updatePersonalMaterial: (id: string, metadata: Record<string, unknown>, files: File[] = []) => {
    const form = new FormData()
    form.append('metadata', JSON.stringify(metadata))
    for (const file of files) form.append('files', file)
    return requestJson<MaterialHitDto>(`/api/materials/personal/entries/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: form,
    })
  },
  deletePersonalMaterial: (id: string) =>
    requestJson<{ ok: true }>(`/api/materials/personal/entries/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  upsertPersonalCollection: (input: {
    id?: string
    name: string
    description?: string
    palette?: string
    refs?: string[]
    prompt?: string
  }) =>
    requestJson<MaterialCollectionHitDto>('/api/materials/personal/collections', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  deletePersonalCollection: (id: string) =>
    requestJson<{ ok: true }>(`/api/materials/personal/collections/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  importPersonalMaterials: (file: File, mode: 'merge' | 'rename' = 'merge') => {
    const form = new FormData()
    form.append('file', file)
    return requestJson<MaterialImportResult>(`/api/materials/personal/import?mode=${mode}`, {
      method: 'POST',
      body: form,
    })
  },
  exportPersonalMaterialsUrl: () => '/api/materials/personal/export',
  materialImageUrl: (opts: {
    ref?: string
    slot?: string
    size?: 'thumb' | 'full'
    pack?: string
    file?: string
    v?: string
  }) => {
    const qs = new URLSearchParams()
    if (opts.pack && opts.file) {
      qs.set('pack', opts.pack)
      qs.set('file', opts.file)
    } else if (opts.ref) {
      qs.set('ref', opts.ref)
      if (opts.slot) qs.set('slot', opts.slot)
      if (opts.size) qs.set('size', opts.size)
    }
    if (opts.v) qs.set('v', opts.v)
    return `/api/materials/image?${qs.toString()}`
  },
  ...computeApi,
  ...jobsApi,
  ...memoryApi,
  ...pipelinesApi,
  ...promptsApi,
  ...ragApi,
  ...workflowApi,
}
