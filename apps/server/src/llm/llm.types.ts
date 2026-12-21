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
  /** Pre-scaled <=1024px WebP base64 images for non-compacted authorized file paths (key: filePath). */
  inlineImageMap?: ReadonlyMap<string, { mimeType: string; data: string }>
  /** Message IDs at or below the compaction watermark whose inline base64 images must be omitted. */
  compactedMessageIds?: ReadonlySet<string>
}

export function formatNoticeText(text: string, opts?: { remainingRetries?: number }): string {
  const retries = opts?.remainingRetries ?? 0
  if (retries > 0) {
    return (
      `[后台任务通知]\n${text}\n`
      + `[提示：已开启自动审图微调重试（剩余自动重试次数：${retries}）。`
      + '请先调用 atelier_critique_image 对刚产出的图像进行审图；仅当发现明显崩坏或废图时才可微调参数提交最多 1 次 comfyui_run / comfyui_rerun 重跑，否则直接向用户汇报结果即可]'
    )
  }
  if (text.includes('[自动审图微调已启用')) {
    return `[后台任务通知]\n${text}`
  }
  return `[后台任务通知]\n${text}\n[提示：以上为后台任务自动通知，仅汇报结果与下一步建议，严禁自行提交新任务]`
}

export interface LlmAdapter {
  readonly id: LlmProviderId
  streamTurn(input: LlmTurnInput): AsyncGenerator<LlmStreamChunk>
  listModels(apiKey: string, baseUrl?: string): Promise<ModelInfo[]>
  discoverModels(apiKey: string, baseUrl?: string): Promise<{ ok: boolean; models: ModelInfo[]; error?: string }>
}
