import crypto from 'node:crypto'
import fs from 'node:fs'
import { GoogleGenAI } from '@google/genai'
import type { Content, Part, ThinkingConfig } from '@google/genai'
import type { MessageDto, ModelInfo } from '@atelier/shared'
import { normalizeCustomGeminiBaseUrl } from '../llm-target.js'
import { MAX_GEMINI_INLINE_BYTES, mimeFromPath } from '../media-utils.js'
import { buildGeminiThinkingConfig, isThinkingUnsupportedError } from './llm-thinking.js'
import {
  formatAssetRefPrompt,
  formatImageRefPrompt,
  formatMaterialRefPrompt,
  formatNoticeText,
  formatRegionEditPrompt,
  formatSkillInvokePrompt,
} from './llm.types.js'
import type { LlmAdapter, LlmStreamChunk, LlmTurnInput } from './llm.types.js'

function readFallbackInlineImage(filePath: string, explicitMime?: string): { mimeType: string; data: string } | null {
  try {
    if (!fs.existsSync(filePath)) return null
    const stat = fs.statSync(filePath)
    if (stat.size <= 0 || stat.size > MAX_GEMINI_INLINE_BYTES) return null
    const mimeType = explicitMime || mimeFromPath(filePath, 'image/png')
    return { mimeType, data: fs.readFileSync(filePath).toString('base64') }
  } catch {
    return null
  }
}

export function buildGeminiContents(
  history: MessageDto[],
  resolvedMaterialImages?: ReadonlyMap<string, { mimeType: string; data: string }>,
  compactedMessageIds?: ReadonlySet<string>,
  inlineImageMap?: ReadonlyMap<string, { mimeType: string; data: string }>,
): Content[] {
  const contents: Content[] = []

  const pushUserParts = (parts: Part[]): void => {
    if (parts.length === 0) return
    const prev = contents[contents.length - 1]
    if (prev && prev.role === 'user' && Array.isArray(prev.parts)) {
      prev.parts.push(...parts)
    } else {
      contents.push({ role: 'user', parts })
    }
  }

  for (const msg of history) {
    if (msg.role === 'user') {
      const skipInline = compactedMessageIds?.has(msg.id) === true
      const parts: Part[] = []
      for (const p of msg.parts) {
        if (p.type === 'text') {
          parts.push({ text: p.text })
        } else if (p.type === 'notice') {
          parts.push({ text: formatNoticeText(p.text) })
        } else if (p.type === 'asset_ref') {
          parts.push({ text: formatAssetRefPrompt(p) })
          if (!skipInline && p.kind === 'image') {
            const preScaled = inlineImageMap?.get(p.path)
            if (preScaled) {
              parts.push({ inlineData: { mimeType: preScaled.mimeType, data: preScaled.data } })
            } else if (inlineImageMap === undefined) {
              const fallback = readFallbackInlineImage(p.path, p.mime || 'image/png')
              if (fallback) parts.push({ inlineData: fallback })
            }
          }
        } else if (p.type === 'material_ref') {
          parts.push({ text: formatMaterialRefPrompt(p) })
          const inline = !skipInline ? resolvedMaterialImages?.get(`${p.ref}#${p.slot ?? ''}`) : undefined
          if (inline) {
            parts.push({ inlineData: { mimeType: inline.mimeType, data: inline.data } })
          }
        } else if (p.type === 'image') {
          parts.push({ text: formatImageRefPrompt(p) })
          if (!skipInline) {
            const preScaled = inlineImageMap?.get(p.path)
            if (preScaled) {
              parts.push({ inlineData: { mimeType: preScaled.mimeType, data: preScaled.data } })
            } else if (inlineImageMap === undefined && (!p.mime || p.mime.startsWith('image/'))) {
              const fallback = readFallbackInlineImage(p.path, p.mime || 'image/png')
              if (fallback) parts.push({ inlineData: fallback })
            }
          }
        } else if (p.type === 'region_edit') {
          parts.push({ text: formatRegionEditPrompt(p) })
          if (!skipInline) {
            const preScaled = inlineImageMap?.get(p.annotatedPath)
            if (preScaled) {
              parts.push({ inlineData: { mimeType: preScaled.mimeType, data: preScaled.data } })
            } else if (inlineImageMap === undefined) {
              const fallback = readFallbackInlineImage(p.annotatedPath)
              if (fallback) parts.push({ inlineData: fallback })
            }
          }
        } else if (p.type === 'skill_invoke') {
          parts.push({ text: formatSkillInvokePrompt(p) })
        }
      }
      pushUserParts(parts)
      continue
    }

    if (msg.role === 'assistant') {
      const parts: Part[] = []
      for (const p of msg.parts) {
        if (p.type === 'reasoning') {
          parts.push({
            text: p.text,
            thought: true,
            ...(p.thoughtSignature ? { thoughtSignature: p.thoughtSignature } : {}),
          } as Part)
        } else if (p.type === 'text' && p.text !== '') {
          parts.push({ text: p.text })
        } else if (p.type === 'tool_call') {
          parts.push({
            functionCall: {
              id: p.callId,
              name: p.name,
              args: p.args ?? {},
            },
            ...(p.thoughtSignature ? { thoughtSignature: p.thoughtSignature } : {}),
          } as Part)
        }
      }
      if (parts.length > 0) contents.push({ role: 'model', parts })
      continue
    }

    if (msg.role === 'tool') {
      const parts: Part[] = []
      for (const p of msg.parts) {
        if (p.type !== 'tool_result') continue
        const responseObj = p.result !== null && typeof p.result === 'object' && !Array.isArray(p.result)
          ? (p.result as Record<string, unknown>)
          : { value: p.result }
        parts.push({
          functionResponse: {
            id: p.callId,
            name: p.name,
            response: responseObj,
          },
        } as Part)
      }
      if (parts.length > 0) contents.push({ role: 'user', parts })
    }
  }

  return contents
}

export class GeminiAdapter implements LlmAdapter {
  readonly id = 'gemini' as const
  private readonly thinkingUnsupportedCache = new Set<string>()
  private readonly maxDowngradeCache = new Set<string>()

  private markBoundedCache(cache: Set<string>, key: string): void {
    if (cache.size >= 100) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
    cache.add(key)
  }

  private isThinkingClientError(err: unknown): boolean {
    const status = (err as { status?: number })?.status
    const msg = err instanceof Error ? err.message : String(err)
    const isClientStatus = typeof status === 'number'
      ? (status === 400 || status === 422)
      : /\b(400|422)\b|INVALID_ARGUMENT/i.test(msg)
    return isClientStatus && isThinkingUnsupportedError(msg)
  }

  async discoverModels(apiKey: string, baseUrl?: string): Promise<{ ok: boolean; models: ModelInfo[]; error?: string }> {
    const cleanKey = apiKey.trim()
    if (!cleanKey) return { ok: false, models: [], error: '请先填写 API Key' }
    const customBase = normalizeCustomGeminiBaseUrl(baseUrl)
    try {
      const ai = new GoogleGenAI({
        apiKey: cleanKey,
        ...(customBase ? { httpOptions: { baseUrl: customBase } } : {}),
      })
      const pager = await ai.models.list()
      const items: ModelInfo[] = []
      for await (const m of pager) {
        const rawName = typeof m.name === 'string' ? m.name.replace(/^models\//, '') : ''
        if (!rawName || /embedding|imagen|veo|tts|audio-only/i.test(rawName)) continue
        const actions = (m as { supportedActions?: string[] }).supportedActions
        if (Array.isArray(actions) && actions.length > 0 && !actions.includes('generateContent')) continue
        items.push({
          id: rawName,
          label: typeof m.displayName === 'string' && m.displayName !== '' ? m.displayName : rawName,
          provider: 'gemini',
          supportsVision: true,
          supportsReasoning: /carbon|helium|neon|pro|thinking/i.test(rawName),
        })
        if (items.length >= 60) break
      }
      if (items.length === 0) return { ok: false, models: [], error: '接口未返回任何可用生成模型' }
      return { ok: true, models: items }
    } catch (err) {
      return { ok: false, models: [], error: err instanceof Error ? err.message : String(err) }
    }
  }

  async listModels(apiKey: string, baseUrl?: string): Promise<ModelInfo[]> {
    const fallback: ModelInfo[] = [
      { id: 'gemini-carbon', label: 'Gemini Carbon', provider: 'gemini', supportsVision: true, supportsReasoning: true },
      { id: 'gemini-helium', label: 'Gemini Helium', provider: 'gemini', supportsVision: true, supportsReasoning: true },
      { id: 'gemini-3.7-flash', label: 'Gemini 3.7 Flash', provider: 'gemini', supportsVision: true },
    ]
    if (!apiKey) return fallback
    const res = await this.discoverModels(apiKey, baseUrl)
    return res.ok && res.models.length > 0 ? res.models : fallback
  }

  async *streamTurn(input: LlmTurnInput): AsyncGenerator<LlmStreamChunk> {
    if (!input.apiKey) throw new Error('尚未配置 Gemini API Key，请点击左下角设置图标填写。')
    const customBase = normalizeCustomGeminiBaseUrl(input.baseUrl)
    const ai = new GoogleGenAI({
      apiKey: input.apiKey,
      ...(customBase ? { httpOptions: { baseUrl: customBase } } : {}),
    })
    const contents = buildGeminiContents(
      input.history,
      input.resolvedMaterialImages,
      input.compactedMessageIds,
      input.inlineImageMap,
    )

    const modelId = input.model || 'gemini-carbon'
    const cacheKey = `${customBase || 'default'}|${modelId}`
    const baseConfig: Record<string, unknown> = {
      systemInstruction: input.systemPrompt,
      abortSignal: input.signal,
      ...(input.sampling?.temperature !== undefined ? { temperature: input.sampling.temperature } : {}),
      ...(input.sampling?.topP !== undefined ? { topP: input.sampling.topP } : {}),
    }
    if (input.tools.length > 0) {
      baseConfig.tools = [
        {
          functionDeclarations: input.tools.map(t => ({
            name: t.name,
            description: t.description,
            parametersJsonSchema: t.parameters,
          })),
        },
      ]
    }

    const openStream = (tc?: ThinkingConfig) =>
      ai.models.generateContentStream({
        model: modelId,
        contents,
        config: tc ? { ...baseConfig, thinkingConfig: tc } : baseConfig,
      })

    const requestedLevel = input.thinkingLevel
    const effectiveLevel = requestedLevel === 'max' && this.maxDowngradeCache.has(cacheKey)
      ? 'high'
      : requestedLevel
    const levelCacheKey = effectiveLevel ? `${cacheKey}|${effectiveLevel}` : ''
    const initialThinking = effectiveLevel && !this.thinkingUnsupportedCache.has(levelCacheKey)
      ? buildGeminiThinkingConfig(effectiveLevel)
      : undefined

    let stream: Awaited<ReturnType<typeof openStream>>
    if (!initialThinking) {
      stream = await openStream()
    } else {
      try {
        stream = await openStream(initialThinking)
      } catch (err) {
        if (input.signal.aborted || !this.isThinkingClientError(err)) throw err
        if (effectiveLevel === 'max' && !this.thinkingUnsupportedCache.has(`${cacheKey}|high`)) {
          try {
            stream = await openStream(buildGeminiThinkingConfig('high'))
            this.markBoundedCache(this.maxDowngradeCache, cacheKey)
          } catch (fallbackErr) {
            if (input.signal.aborted || !this.isThinkingClientError(fallbackErr)) throw fallbackErr
            stream = await openStream()
            this.markBoundedCache(this.thinkingUnsupportedCache, `${cacheKey}|max`)
            this.markBoundedCache(this.thinkingUnsupportedCache, `${cacheKey}|high`)
          }
        } else {
          stream = await openStream()
          this.markBoundedCache(this.thinkingUnsupportedCache, levelCacheKey)
        }
      }
    }

    for await (const chunk of stream) {
      if (input.signal.aborted) break

      if (chunk.usageMetadata) {
        const meta = chunk.usageMetadata as typeof chunk.usageMetadata & { thoughtsTokenCount?: number }
        const cachedTokens = meta.cachedContentTokenCount
        const baseCandidates = meta.candidatesTokenCount
        const thoughts = typeof meta.thoughtsTokenCount === 'number' && Number.isFinite(meta.thoughtsTokenCount)
          ? meta.thoughtsTokenCount
          : 0
        const completionTokens = typeof baseCandidates === 'number' ? baseCandidates + thoughts : (thoughts > 0 ? thoughts : undefined)
        yield {
          type: 'usage',
          promptTokens: meta.promptTokenCount,
          completionTokens,
          totalTokens: meta.totalTokenCount,
          ...(typeof cachedTokens === 'number' && Number.isFinite(cachedTokens) ? { cachedTokens } : {}),
        }
      }

      const parts = chunk.candidates?.[0]?.content?.parts
      if (!Array.isArray(parts)) continue
      for (const rawPart of parts) {
        const part = rawPart as Part & { thought?: boolean; thoughtSignature?: string }
        if (part.thought === true) {
          if (typeof part.text === 'string' && part.text !== '') {
            yield { type: 'reasoning_delta', delta: part.text }
          }
          if (part.thoughtSignature) {
            yield { type: 'reasoning_signature', thoughtSignature: part.thoughtSignature }
          }
          continue
        }
        if (part.functionCall && typeof part.functionCall.name === 'string') {
          const fc = part.functionCall as { id?: string; name: string; args?: Record<string, unknown> }
          yield {
            type: 'tool_call',
            callId: fc.id || `call_${crypto.randomUUID().slice(0, 8)}`,
            name: fc.name,
            args: fc.args && typeof fc.args === 'object' ? fc.args : {},
            ...(part.thoughtSignature ? { thoughtSignature: part.thoughtSignature } : {}),
          }
          continue
        }
        if (typeof part.text === 'string' && part.text !== '') {
          yield { type: 'text_delta', delta: part.text }
        }
      }
    }
  }
}
