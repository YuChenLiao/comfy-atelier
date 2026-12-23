import crypto from 'node:crypto'
import type { MessageDto, ModelInfo } from '@atelier/shared'
import { isLoopbackBaseUrl } from '../llm-target.js'
import {
  formatAssetRefPrompt,
  formatImageRefPrompt,
  formatMaterialRefPrompt,
  formatNoticeText,
  formatRegionEditPrompt,
  formatSkillInvokePrompt,
} from './llm.types.js'
import { buildDeepSeekThinkingFields, isThinkingUnsupportedError } from './llm-thinking.js'
import type { LlmAdapter, LlmStreamChunk, LlmTurnInput } from './llm.types.js'

export type OpenAiContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

interface OpenAiMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content?: string | OpenAiContentPart[] | null
  reasoning_content?: string
  tool_calls?: Array<{
    id: string
    type: 'function'
    function: { name: string; arguments: string }
  }>
  tool_call_id?: string
}

export interface DeepSeekBuildOptions {
  resolvedMaterialImages?: ReadonlyMap<string, { mimeType: string; data: string }>
  inlineImageMap?: ReadonlyMap<string, { mimeType: string; data: string }>
  compactedMessageIds?: ReadonlySet<string>
}

function mergeUserContent(
  prev: string | OpenAiContentPart[] | null | undefined,
  next: string | OpenAiContentPart[],
): string | OpenAiContentPart[] {
  if (typeof prev === 'string' && typeof next === 'string') {
    return [prev, next].filter(Boolean).join('\n\n')
  }
  const toParts = (val: string | OpenAiContentPart[] | null | undefined): OpenAiContentPart[] => {
    if (!val) return []
    if (typeof val === 'string') return val ? [{ type: 'text', text: val }] : []
    return [...val]
  }
  const merged = [...toParts(prev), ...toParts(next)]
  return merged.length > 0 ? merged : ''
}

export function buildDeepSeekMessages(
  systemPrompt: string,
  history: MessageDto[],
  opts?: DeepSeekBuildOptions,
): OpenAiMessage[] {
  const out: OpenAiMessage[] = [{ role: 'system', content: systemPrompt }]
  const inlineImageMap = opts?.inlineImageMap
  const resolvedMaterialImages = opts?.resolvedMaterialImages
  const compactedMessageIds = opts?.compactedMessageIds

  let lastUserIdx = -1
  for (let i = history.length - 1; i >= 0; i -= 1) {
    if (history[i]!.role === 'user') {
      lastUserIdx = i
      break
    }
  }

  for (let idx = 0; idx < history.length; idx += 1) {
    const msg = history[idx]!
    if (msg.role === 'user') {
      const skipInline = compactedMessageIds?.has(msg.id) === true
      const texts: string[] = []
      const imgRefs: string[] = []
      const imageParts: OpenAiContentPart[] = []

      for (const p of msg.parts) {
        if (p.type === 'text') texts.push(p.text)
        else if (p.type === 'notice') texts.push(formatNoticeText(p.text))
        else if (p.type === 'image') {
          imgRefs.push(formatImageRefPrompt(p))
          if (!skipInline) {
            const img = inlineImageMap?.get(p.path)
            if (img) {
              imageParts.push({ type: 'image_url', image_url: { url: `data:${img.mimeType};base64,${img.data}` } })
            }
          }
        } else if (p.type === 'asset_ref') {
          imgRefs.push(formatAssetRefPrompt(p))
          if (!skipInline && p.kind === 'image') {
            const img = inlineImageMap?.get(p.path)
            if (img) {
              imageParts.push({ type: 'image_url', image_url: { url: `data:${img.mimeType};base64,${img.data}` } })
            }
          }
        } else if (p.type === 'material_ref') {
          imgRefs.push(formatMaterialRefPrompt(p))
          if (!skipInline && resolvedMaterialImages) {
            const matKey = `${p.ref}#${p.slot ?? ''}`
            const img = resolvedMaterialImages.get(matKey)
            if (img) {
              imageParts.push({ type: 'image_url', image_url: { url: `data:${img.mimeType};base64,${img.data}` } })
            }
          }
        } else if (p.type === 'region_edit') {
          imgRefs.push(formatRegionEditPrompt(p))
          if (!skipInline) {
            const img = inlineImageMap?.get(p.annotatedPath)
            if (img) {
              imageParts.push({ type: 'image_url', image_url: { url: `data:${img.mimeType};base64,${img.data}` } })
            }
          }
        } else if (p.type === 'skill_invoke') {
          imgRefs.push(formatSkillInvokePrompt(p))
        }
      }

      const textJoined = [...texts, ...imgRefs].join('\n').trim()
      const nextContent: string | OpenAiContentPart[] = imageParts.length > 0
        ? [...(textJoined ? [{ type: 'text' as const, text: textJoined }] : []), ...imageParts]
        : textJoined

      const prev = out[out.length - 1]
      if (prev && prev.role === 'user') {
        prev.content = mergeUserContent(prev.content, nextContent)
      } else {
        out.push({
          role: 'user',
          content: nextContent,
        })
      }
      continue
    }

    if (msg.role === 'assistant') {
      let content = ''
      let reasoning = ''
      const toolCalls: NonNullable<OpenAiMessage['tool_calls']> = []
      for (const p of msg.parts) {
        if (p.type === 'text') content += p.text
        else if (p.type === 'reasoning') reasoning += p.text
        else if (p.type === 'tool_call') {
          toolCalls.push({
            id: p.callId,
            type: 'function',
            function: { name: p.name, arguments: JSON.stringify(p.args ?? {}) },
          })
        }
      }
      const entry: OpenAiMessage = {
        role: 'assistant',
        content: content || '',
      }
      if (reasoning !== '' && idx > lastUserIdx) entry.reasoning_content = reasoning
      if (toolCalls.length > 0) entry.tool_calls = toolCalls
      out.push(entry)
      continue
    }

    if (msg.role === 'tool') {
      for (const p of msg.parts) {
        if (p.type !== 'tool_result') continue
        out.push({
          role: 'tool',
          tool_call_id: p.callId,
          content: typeof p.result === 'string' ? p.result : JSON.stringify(p.result ?? {}),
        })
      }
    }
  }
  return out
}

function normalizeOpenAiBaseUrl(raw?: string): string {
  return (raw?.trim() || 'https://api.deepseek.com').replace(/\/+$/, '')
}

export class DeepSeekAdapter implements LlmAdapter {
  readonly id = 'deepseek' as const
  private readonly visionUnsupportedCache = new Set<string>()
  private readonly samplingUnsupportedCache = new Set<string>()
  private readonly thinkingUnsupportedCache = new Set<string>()
  private readonly maxDowngradeCache = new Set<string>()

  private markBoundedCache(cache: Set<string>, key: string): void {
    if (cache.size >= 100) {
      const oldest = cache.keys().next().value
      if (oldest !== undefined) cache.delete(oldest)
    }
    cache.add(key)
  }

  private markVisionUnsupported(key: string): void {
    this.markBoundedCache(this.visionUnsupportedCache, key)
  }

  private markSamplingUnsupported(key: string): void {
    this.markBoundedCache(this.samplingUnsupportedCache, key)
  }

  async discoverModels(apiKey: string, baseUrl?: string): Promise<{ ok: boolean; models: ModelInfo[]; error?: string }> {
    const cleanKey = apiKey.trim()
    const base = normalizeOpenAiBaseUrl(baseUrl)
    if (!cleanKey && !isLoopbackBaseUrl(base)) return { ok: false, models: [], error: '请先填写 API Key' }
    const candidates = base.endsWith('/v1')
      ? [`${base}/models`]
      : [`${base}/models`, `${base}/v1/models`]

    let lastErr = ''
    for (const url of candidates) {
      try {
        const res = await fetch(url, {
          ...(cleanKey ? { headers: { Authorization: `Bearer ${cleanKey}` } } : {}),
          signal: AbortSignal.timeout(10_000),
        })
        if (!res.ok) {
          const text = await res.text().catch(() => '')
          lastErr = `HTTP ${res.status}${text ? `: ${text.slice(0, 120)}` : ''}`
          if (res.status === 404 && candidates.length > 1) continue
          return { ok: false, models: [], error: lastErr }
        }
        const json = (await res.json()) as { data?: Array<{ id?: string }> }
        const ids = (json.data ?? [])
          .map(d => d.id)
          .filter((id): id is string => typeof id === 'string' && id !== '')
        if (ids.length === 0) return { ok: false, models: [], error: '接口未返回任何可用模型' }
        return {
          ok: true,
          models: ids.map(id => ({
            id,
            label: id,
            provider: 'deepseek' as const,
            supportsReasoning: /reasoner|r1|thinking|o1|o3|o4/i.test(id),
          })),
        }
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err)
      }
    }
    return { ok: false, models: [], error: lastErr || '请求模型列表失败' }
  }

  async listModels(apiKey: string, baseUrl = 'https://api.deepseek.com'): Promise<ModelInfo[]> {
    let isOfficialDeepSeek = false
    try {
      const host = new URL(baseUrl).hostname.toLowerCase()
      isOfficialDeepSeek = host === 'api.deepseek.com' || host.endsWith('.deepseek.com')
    } catch {
      isOfficialDeepSeek = false
    }
    const fallback: ModelInfo[] = isOfficialDeepSeek
      ? [
          { id: 'deepseek-chat', label: 'deepseek-chat', provider: 'deepseek' },
          { id: 'deepseek-reasoner', label: 'deepseek-reasoner', provider: 'deepseek', supportsReasoning: true },
        ]
      : []
    if (!apiKey && !isLoopbackBaseUrl(baseUrl)) return fallback
    const res = await this.discoverModels(apiKey, baseUrl)
    return res.ok && res.models.length > 0 ? res.models : fallback
  }

  async *streamTurn(input: LlmTurnInput): AsyncGenerator<LlmStreamChunk> {
    const baseUrl = (input.baseUrl ?? 'https://api.deepseek.com').replace(/\/+$/, '')
    const cleanKey = input.apiKey.trim()
    if (!cleanKey && !isLoopbackBaseUrl(baseUrl)) {
      throw new Error('尚未配置 OpenAI 兼容接口 API Key，请点击左下角设置图标填写（本机 Ollama/vLLM 请将 Base URL 设为回环地址）。')
    }
    const modelId = input.model || 'deepseek-chat'
    const cacheKey = `${baseUrl}|${modelId}`
    const allowMultimodal = !this.visionUnsupportedCache.has(cacheKey)
    const allowSampling = Boolean(input.sampling) && !this.samplingUnsupportedCache.has(cacheKey)
    const initialThinkingLevel = input.thinkingLevel === 'max' && this.maxDowngradeCache.has(cacheKey)
      ? 'high'
      : input.thinkingLevel
    const initialTierKey = initialThinkingLevel ? `${cacheKey}|${initialThinkingLevel}` : ''
    const allowThinking = Boolean(initialThinkingLevel && initialThinkingLevel !== 'auto')
      && !this.thinkingUnsupportedCache.has(initialTierKey)

    const buildBody = (
      withImages: boolean,
      withSampling: boolean,
      thinkingLvl: LlmTurnInput['thinkingLevel'],
    ): { body: Record<string, unknown>; hasImageParts: boolean; hasSampling: boolean; hasThinking: boolean } => {
      const msgs = withImages
        ? buildDeepSeekMessages(input.systemPrompt, input.history, {
            resolvedMaterialImages: input.resolvedMaterialImages,
            inlineImageMap: input.inlineImageMap,
            compactedMessageIds: input.compactedMessageIds,
          })
        : buildDeepSeekMessages(input.systemPrompt, input.history)
      const hasImageParts = msgs.some(m => Array.isArray(m.content) && m.content.some(p => p.type === 'image_url'))
      const samplingFields: Record<string, unknown> = {}
      if (withSampling && input.sampling) {
        if (input.sampling.temperature !== undefined) samplingFields.temperature = input.sampling.temperature
        if (input.sampling.topP !== undefined) samplingFields.top_p = input.sampling.topP
      }
      const hasSampling = Object.keys(samplingFields).length > 0
      const thinkingFields = thinkingLvl && thinkingLvl !== 'auto'
        ? buildDeepSeekThinkingFields(thinkingLvl)
        : {}
      const hasThinking = Object.keys(thinkingFields).length > 0
      return {
        hasImageParts,
        hasSampling,
        hasThinking,
        body: {
          model: modelId,
          stream: true,
          stream_options: { include_usage: true },
          messages: msgs,
          ...samplingFields,
          ...thinkingFields,
          ...(input.tools.length > 0
            ? {
                tools: input.tools.map(t => ({
                  type: 'function',
                  function: {
                    name: t.name,
                    description: t.description,
                    parameters: t.parameters,
                  },
                })),
              }
            : {}),
        },
      }
    }

    const doFetch = (payload: Record<string, unknown>) =>
      fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(cleanKey ? { Authorization: `Bearer ${cleanKey}` } : {}),
        },
        body: JSON.stringify(payload),
        signal: input.signal,
      })

    let useImages = allowMultimodal
    let useSampling = allowSampling
    let activeThinkingLvl: LlmTurnInput['thinkingLevel'] = allowThinking ? initialThinkingLevel : undefined
    let droppedSampling = false
    let downgradedMaxToHigh = false
    const droppedThinkingTiers: string[] = []
    let droppedVision = false
    let attempt = buildBody(useImages, useSampling, activeThinkingLvl)
    let res = await doFetch(attempt.body)
    let lastErrText = ''

    for (let retry = 0; retry < 4 && !res.ok && (res.status === 400 || res.status === 422) && !input.signal.aborted; retry += 1) {
      lastErrText = await res.text().catch(() => '')
      const isSamplingErr = attempt.hasSampling && /(temperature|top_p|top-p)/i.test(lastErrText)
      if (isSamplingErr) {
        useSampling = false
        droppedSampling = true
        attempt = buildBody(useImages, false, activeThinkingLvl)
        lastErrText = ''
        res = await doFetch(attempt.body)
        continue
      }
      const isThinkingErr = attempt.hasThinking && isThinkingUnsupportedError(lastErrText)
      if (isThinkingErr) {
        if (activeThinkingLvl === 'max' && !this.thinkingUnsupportedCache.has(`${cacheKey}|high`)) {
          activeThinkingLvl = 'high'
          downgradedMaxToHigh = true
        } else {
          if (activeThinkingLvl) droppedThinkingTiers.push(`${cacheKey}|${activeThinkingLvl}`)
          if (downgradedMaxToHigh) droppedThinkingTiers.push(`${cacheKey}|max`)
          activeThinkingLvl = undefined
        }
        attempt = buildBody(useImages, useSampling, activeThinkingLvl)
        lastErrText = ''
        res = await doFetch(attempt.body)
        continue
      }
      if (attempt.hasImageParts) {
        useImages = false
        droppedVision = true
        attempt = buildBody(false, useSampling, activeThinkingLvl)
        lastErrText = ''
        res = await doFetch(attempt.body)
        continue
      }
      break
    }

    if (res.ok) {
      if (droppedSampling) this.markSamplingUnsupported(cacheKey)
      if (droppedThinkingTiers.length > 0) {
        for (const tierKey of droppedThinkingTiers) this.markBoundedCache(this.thinkingUnsupportedCache, tierKey)
      } else if (downgradedMaxToHigh) {
        this.markBoundedCache(this.maxDowngradeCache, cacheKey)
      }
      if (droppedVision) this.markVisionUnsupported(cacheKey)
    }

    if (!res.ok || !res.body) {
      const errText = lastErrText || (await res.text().catch(() => ''))
      throw new Error(`DeepSeek API 请求失败 (HTTP ${res.status}): ${errText.slice(0, 400)}`)
    }

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    const toolAcc = new Map<number, { id: string; name: string; args: string }>()

    const processLine = function* (line: string): Generator<LlmStreamChunk> {
      const trimmed = line.trim()
      if (!trimmed.startsWith('data:')) return
      const data = trimmed.slice(5).trim()
      if (data === '' || data === '[DONE]') return
      let parsed: {
        choices?: Array<{ delta?: { content?: string | null; reasoning_content?: string | null; tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }> } }>
        usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number; prompt_cache_hit_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } }
      }
      try { parsed = JSON.parse(data) } catch { return }

      if (parsed.usage) {
        const cachedTokens = parsed.usage.prompt_cache_hit_tokens ?? parsed.usage.prompt_tokens_details?.cached_tokens
        yield {
          type: 'usage',
          promptTokens: parsed.usage.prompt_tokens,
          completionTokens: parsed.usage.completion_tokens,
          totalTokens: parsed.usage.total_tokens,
          ...(typeof cachedTokens === 'number' && Number.isFinite(cachedTokens) ? { cachedTokens } : {}),
        }
      }

      const delta = parsed.choices?.[0]?.delta
      if (!delta) return
      if (typeof delta.reasoning_content === 'string' && delta.reasoning_content !== '') {
        yield { type: 'reasoning_delta', delta: delta.reasoning_content }
      }
      if (typeof delta.content === 'string' && delta.content !== '') {
        yield { type: 'text_delta', delta: delta.content }
      }
      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = tc.index ?? 0
          let acc = toolAcc.get(idx)
          if (!acc) {
            acc = { id: tc.id || `call_${crypto.randomUUID().slice(0, 8)}`, name: '', args: '' }
            toolAcc.set(idx, acc)
          } else if (tc.id) {
            acc.id = tc.id
          }
          if (tc.function?.name) acc.name += tc.function.name
          if (tc.function?.arguments) acc.args += tc.function.arguments
        }
      }
    }

    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ''

      for (const line of lines) {
        yield* processLine(line)
      }
    }

    buffer += decoder.decode()
    if (buffer.trim() !== '') {
      for (const line of buffer.split(/\r?\n/)) {
        yield* processLine(line)
      }
    }

    for (const acc of [...toolAcc.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v)) {
      if (!acc.name) continue
      let args: Record<string, unknown> = {}
      let parseError: string | undefined
      if (acc.args.trim() !== '') {
        try {
          const parsed = JSON.parse(acc.args)
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            args = parsed as Record<string, unknown>
          } else {
            parseError = '工具参数顶层必须是 JSON 对象'
          }
        } catch (err) {
          parseError = err instanceof Error ? err.message : String(err)
        }
      }
      yield {
        type: 'tool_call',
        callId: acc.id,
        name: acc.name,
        args,
        ...(parseError ? { parseError, rawArguments: acc.args } : {}),
      }
    }
  }
}
