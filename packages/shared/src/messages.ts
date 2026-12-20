import type { AssetKind, LlmProviderId, ToolsetMode } from './models.js'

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

export type MessagePart =
  | TextPart
  | ReasoningPart
  | ImageRefPart
  | ToolCallPart
  | ToolResultPart
  | NoticePart
  | AssetRefPart

export interface ConversationDto {
  id: string
  title: string
  provider: LlmProviderId
  model: string
  toolset: ToolsetMode
  contextEpoch: number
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
  } | null
  createdAt: string
}

export interface CreateConversationInput {
  title?: string
  provider?: LlmProviderId
  model?: string
  toolset?: ToolsetMode
}

export interface UpdateConversationInput {
  title?: string
  provider?: LlmProviderId
  model?: string
  toolset?: ToolsetMode
}

export interface ChatRequestInput {
  text: string
  /** Opaque ids issued by POST /api/media/upload; never filesystem paths. */
  images?: Array<{ uploadId: string }>
  /** Server-issued asset UUIDs attached via "Add to chat"; never filesystem paths. */
  assetIds?: string[]
  provider?: LlmProviderId
  model?: string
  toolset?: ToolsetMode
  /** Client-generated turn UUID used to deduplicate POST /chat against GET /events. */
  clientTurnId?: string
}

export interface UploadedMediaDto {
  id: string
  path: string
  name: string
  mime: string
  size: number
}
