import type { AssetKind, LlmProviderId, LlmThinkingLevel, MaterialCropDto, MaterialRole } from './models.js'

export type MessageRole = 'system' | 'user' | 'assistant' | 'tool'

export interface TextPart {
  type: 'text'
  text: string
}

export interface ReasoningPart {
  type: 'reasoning'
  text: string
  /** Gemini 4 multi-step function calling requires echoing thoughtSignature back. */
  thoughtSignature?: string
}

export interface ImageRefPart {
  type: 'image'
  path: string
  name?: string
  mime?: string
}

export interface ToolCallPart {
  type: 'tool_call'
  callId: string
  name: string
  args: Record<string, unknown>
  /** Gemini 4 thoughtSignature attached to the functionCall part. */
  thoughtSignature?: string
}

export interface ToolResultPart {
  type: 'tool_result'
  callId: string
  name: string
  result: unknown
  isError?: boolean
  promptIds?: string[]
}

export interface NoticePart {
  type: 'notice'
  text: string
}

export interface AssetRefPart {
  type: 'asset_ref'
  assetId: string
  path: string
  name: string
  mime: string
  kind: AssetKind
  workflowId?: string
  width?: number | null
  height?: number | null
  seed?: string
  promptSummary?: string
}

export interface MaterialRefPart {
  type: 'material_ref'
  /** Standard '<packId>:<id>' aligned with @cwb/core */
  ref: string
  kind: 'entry' | 'collection'
  packId: string
  packName: string
  name: string
  role?: MaterialRole
  slot?: string
  slotLabel?: string
  hasImage: boolean
  imageFile?: string
  crop?: MaterialCropDto
  promptSummary?: string
}

export type RegionEditMode = 'inpaint' | 'annotate' | 'both'

export interface NormalizedBBox {
  x: number
  y: number
  w: number
  h: number
  note?: string
}

export interface RegionEditPart {
  type: 'region_edit'
  basePath: string
  assetId?: string
  promptId?: string
  maskPath?: string
  annotatedPath: string
  width: number
  height: number
  mode: RegionEditMode
  maskCoverage: number
  bboxes: NormalizedBBox[]
}

export interface SkillInvokePart {
  type: 'skill_invoke'
  skillId: string
  name: string
  body: string
}

export type MessagePart =
  | TextPart
  | ReasoningPart
  | ImageRefPart
  | ToolCallPart
  | ToolResultPart
  | NoticePart
  | AssetRefPart
  | MaterialRefPart
  | RegionEditPart
  | SkillInvokePart

export interface ContextCompactionSummary {
  upToSeq: number
  compactedMessageCount: number
  summary: string
  createdAt: string
}

export interface ConversationDto {
  id: string
  title: string
  provider: LlmProviderId
  model: string
  thinkingLevel?: LlmThinkingLevel
  modeId: string
  modeName?: string
  contextEpoch: number
  compactSummary?: ContextCompactionSummary | null
  pinned?: boolean
  createdAt: string
  updatedAt: string
}

export interface MessageDto {
  id: string
  conversationId: string
  role: MessageRole
  parts: MessagePart[]
  tokenUsage?: {
    promptTokens?: number
    completionTokens?: number
    totalTokens?: number
    cachedTokens?: number
    provider?: string
    model?: string
  } | null
  createdAt: string
}

export interface CreateConversationInput {
  title?: string
  provider?: LlmProviderId
  model?: string
  thinkingLevel?: LlmThinkingLevel
  modeId?: string
}

export interface UpdateConversationInput {
  title?: string
  pinned?: boolean
  provider?: LlmProviderId
  model?: string
  thinkingLevel?: LlmThinkingLevel
  modeId?: string
}

export interface RegionEditInput {
  baseAssetId?: string
  basePromptId?: string
  baseArtifactIndex?: number
  baseUploadId?: string
  maskUploadId?: string
  annotatedUploadId: string
  mode: RegionEditMode
  maskCoverage: number
  bboxes: NormalizedBBox[]
}

export interface ChatRequestInput {
  text: string
  /** Opaque ids issued by POST /api/media/upload; never filesystem paths. */
  images?: Array<{ uploadId: string }>
  /** Server-issued asset UUIDs attached via "Add to chat"; never filesystem paths. */
  assetIds?: string[]
  /** Material references ('<packId>:<id>') attached via "Add to chat"; never filesystem paths. */
  materialRefs?: Array<{ ref: string; kind?: 'entry' | 'collection'; slot?: string }>
  /** Server-issued region-edit payloads (base + mask/annotated uploads + normalized bboxes). */
  regionEdits?: RegionEditInput[]
  provider?: LlmProviderId
  model?: string
  thinkingLevel?: LlmThinkingLevel
  /** Client-generated turn UUID used to deduplicate POST /chat against GET /events. */
  clientTurnId?: string
}

export interface RegenerateTurnInput {
  messageId?: string
  editedText?: string
  provider?: LlmProviderId
  model?: string
  thinkingLevel?: LlmThinkingLevel
  clientTurnId?: string
}

export interface ForkConversationInput {
  upToMessageId: string
  title?: string
}

export interface CompactConversationResult {
  compacted: boolean
  conversation: ConversationDto
  summary?: ContextCompactionSummary
  reason?: string
}

export interface UploadedMediaDto {
  id: string
  path: string
  name: string
  mime: string
  size: number
}
