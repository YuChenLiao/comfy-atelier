import type { LlmProviderId, MessageDto, ModelInfo } from '@atelier/shared'

export interface LlmToolDef {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export type LlmStreamChunk =
  | { type: 'reasoning_delta'; delta: string }
  | { type: 'text_delta'; delta: string }
  | {
      type: 'tool_call'
      callId: string
      name: string
      args: Record<string, unknown>
      thoughtSignature?: string
      /** Set when upstream emitted malformed or non-object JSON arguments. */
      parseError?: string
      rawArguments?: string
    }
  | {
      type: 'reasoning_signature'
      thoughtSignature: string
    }
  | {
      type: 'usage'
      promptTokens?: number
      completionTokens?: number
      totalTokens?: number
    }

export interface LlmTurnInput {
  model: string
  systemPrompt: string
  history: MessageDto[]
  tools: LlmToolDef[]
  signal: AbortSignal
  apiKey: string
  baseUrl?: string
  /** Ephemeral in-memory base64 images for authorized personal MaterialRefParts (key: `${ref}#${slot ?? ''}`). */
  resolvedMaterialImages?: ReadonlyMap<string, { mimeType: string; data: string }>
}

export interface LlmAdapter {
  readonly id: LlmProviderId
  streamTurn(input: LlmTurnInput): AsyncGenerator<LlmStreamChunk>
  listModels(apiKey: string, baseUrl?: string): Promise<ModelInfo[]>
  discoverModels(apiKey: string, baseUrl?: string): Promise<{ ok: boolean; models: ModelInfo[]; error?: string }>
}
