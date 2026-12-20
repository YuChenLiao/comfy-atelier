import crypto from 'node:crypto'
import type { MessageDto, ModelInfo } from '@atelier/shared'
import { formatNoticeText } from './llm.types.js'
import type { LlmAdapter, LlmStreamChunk, LlmTurnInput } from './llm.types.js'

interface OpenAiMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content?: string | null
  reasoning_content?: string
  tool_calls?: Array<{
    id: string
    type: 'function'
    function: { name: string; arguments: string }
  }>
  tool_call_id?: string
}

export function buildDeepSeekMessages(systemPrompt: string, history: MessageDto[]): OpenAiMessage[] {
  const out: OpenAiMessage[] = [{ role: 'system', content: systemPrompt }]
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
      const texts: string[] = []
      const imgRefs: string[] = []
      for (const p of msg.parts) {
        if (p.type === 'text') texts.push(p.text)
        else if (p.type === 'notice') texts.push(formatNoticeText(p.text))
        else if (p.type === 'image') imgRefs.push(`[用户参考图本地路径: ${p.path}${p.name ? ` (${p.name})` : ''}]`)
        else if (p.type === 'asset_ref') {
          const dims = p.width && p.height ? ` | 尺寸=${p.width}x${p.height}` : ''
          const wf = p.workflowId ? ` | 工作流=${p.workflowId}` : ''
          const seed = p.seed ? ` | seed=${p.seed}` : ''
          const summary = p.promptSummary ? ` | 摘要="${p.promptSummary}"` : ''
          imgRefs.push(
            `[引用资产 assetId=${p.assetId} | 文件=${p.name} | 路径=${p.path}${wf}${dims}${seed}${summary}]`
            + `（如需完整正/负提示词与全部参数，请调用 atelier_inspect_asset(assetId="${p.assetId}")）`,
          )
        } else if (p.type === 'material_ref') {
          const role = p.role ? ` | 角色=${p.role}` : ''
          const slot = p.slot ? ` | 槽位=${p.slot}` : ''
          const kind = p.kind === 'collection' ? ' | 类型=组合卡' : ''
          const summary = p.promptSummary ? ` | 摘要="${p.promptSummary}"` : ''
          imgRefs.push(
            `[引用素材 ref=${p.ref} | 名称="${p.name}"${kind}${role}${slot}${summary}]`
            + `（如需完整提示词、设计要点、组合卡成员或将参考图落盘给图槽，请调用 atelier_inspect_material(ref="${p.ref}", kind="${p.kind}"${p.slot ? `, slot="${p.slot}"` : ''})）`,
          )
        }
      }
      const nextContent = [...texts, ...imgRefs].join('\n').trim() || ''
      const prev = out[out.length - 1]
      if (prev && prev.role === 'user') {
        const merged = [prev.content ?? '', nextContent].filter(Boolean).join('\n\n')
        prev.content = merged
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

  async discoverModels(apiKey: string, baseUrl?: string): Promise<{ ok: boolean; models: ModelInfo[]; error?: string }> {
    const cleanKey = apiKey.trim()
    if (!cleanKey) return { ok: false, models: [], error: '请先填写 API Key' }
    const base = normalizeOpenAiBaseUrl(baseUrl)
    const candidates = base.endsWith('/v1')
      ? [`${base}/models`]
      : [`${base}/models`, `${base}/v1/models`]

    let lastErr = ''
    for (const url of candidates) {
      try {
        const res = await fetch(url, {
          headers: { Authorization: `Bearer ${cleanKey}` },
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
    const fallback: ModelInfo[] = [
      { id: 'deepseek-chat', label: 'deepseek-chat', provider: 'deepseek' },
      { id: 'deepseek-reasoner', label: 'deepseek-reasoner', provider: 'deepseek', supportsReasoning: true },
    ]
    if (!apiKey) return fallback
    const res = await this.discoverModels(apiKey, baseUrl)
    return res.ok && res.models.length > 0 ? res.models : fallback
  }

  async *streamTurn(input: LlmTurnInput): AsyncGenerator<LlmStreamChunk> {
    if (!input.apiKey) throw new Error('尚未配置 DeepSeek API Key，请点击左下角设置图标填写。')
    const baseUrl = (input.baseUrl ?? 'https://api.deepseek.com').replace(/\/+$/, '')

    const body: Record<string, unknown> = {
      model: input.model || 'deepseek-chat',
      stream: true,
      stream_options: { include_usage: true },
      messages: buildDeepSeekMessages(input.systemPrompt, input.history),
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
    }

    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${input.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: input.signal,
    })

    if (!res.ok || !res.body) {
      const errText = await res.text().catch(() => '')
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
        choices?: Array<{
          delta?: {
            content?: string | null
            reasoning_content?: string | null
            tool_calls?: Array<{
              index?: number
              id?: string
              function?: { name?: string; arguments?: string }
            }>
          }
        }>
        usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
      }
      try {
        parsed = JSON.parse(data)
      } catch {
        return
      }

      if (parsed.usage) {
        yield {
          type: 'usage',
          promptTokens: parsed.usage.prompt_tokens,
          completionTokens: parsed.usage.completion_tokens,
          totalTokens: parsed.usage.total_tokens,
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
