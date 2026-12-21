import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { GoogleGenAI } from '@google/genai'
import type { Content, Part } from '@google/genai'
import type { MessageDto, ModelInfo } from '@atelier/shared'
import { formatNoticeText, formatRegionEditPrompt } from './llm.types.js'
import type { LlmAdapter, LlmStreamChunk, LlmTurnInput } from './llm.types.js'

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
          const dims = p.width && p.height ? ` | 尺寸=${p.width}x${p.height}` : ''
          const wf = p.workflowId ? ` | 工作流=${p.workflowId}` : ''
          const seed = p.seed ? ` | seed=${p.seed}` : ''
          const summary = p.promptSummary ? ` | 摘要="${p.promptSummary}"` : ''
          parts.push({
            text:
              `[引用资产 assetId=${p.assetId} | 文件=${p.name} | 路径=${p.path}${wf}${dims}${seed}${summary}]`
              + `（如需完整正/负提示词与全部参数，请调用 atelier_inspect_asset(assetId="${p.assetId}")）`,
          })
          if (!skipInline && p.kind === 'image') {
            const preScaled = inlineImageMap?.get(p.path)
            if (preScaled) {
              parts.push({ inlineData: { mimeType: preScaled.mimeType, data: preScaled.data } })
            } else if (inlineImageMap === undefined) {
              try {
                if (fs.existsSync(p.path)) {
                  const stat = fs.statSync(p.path)
                  if (stat.size > 0 && stat.size <= 4 * 1024 * 1024) {
                    parts.push({
                      inlineData: {
                        mimeType: p.mime || 'image/png',
                        data: fs.readFileSync(p.path).toString('base64'),
                      },
                    })
                  }
                }
              } catch {
                // 读图失败仍保留文本引用摘要
              }
            }
          }
        } else if (p.type === 'material_ref') {
          const role = p.role ? ` | 角色=${p.role}` : ''
          const slot = p.slot ? ` | 槽位=${p.slot}` : ''
          const kind = p.kind === 'collection' ? ' | 类型=组合卡' : ''
          const summary = p.promptSummary ? ` | 摘要="${p.promptSummary}"` : ''
          parts.push({
            text:
              `[引用素材 ref=${p.ref} | 名称="${p.name}"${kind}${role}${slot}${summary}]`
              + `（如需完整提示词、设计要点、组合卡成员或将参考图落盘给图槽，请调用 atelier_inspect_material(ref="${p.ref}", kind="${p.kind}"${p.slot ? `, slot="${p.slot}"` : ''})）`,
          })
          const inline = !skipInline ? resolvedMaterialImages?.get(`${p.ref}#${p.slot ?? ''}`) : undefined
          if (inline) {
            parts.push({ inlineData: { mimeType: inline.mimeType, data: inline.data } })
          }
        } else if (p.type === 'image') {
          parts.push({ text: `[用户参考图本地路径: ${p.path}${p.name ? ` (${p.name})` : ''}]` })
          if (!skipInline) {
            const preScaled = inlineImageMap?.get(p.path)
            if (preScaled) {
              parts.push({ inlineData: { mimeType: preScaled.mimeType, data: preScaled.data } })
            } else if (inlineImageMap === undefined && (!p.mime || p.mime.startsWith('image/'))) {
              try {
                if (fs.existsSync(p.path)) {
                  const stat = fs.statSync(p.path)
                  if (stat.size > 0 && stat.size <= 4 * 1024 * 1024) {
                    parts.push({
                      inlineData: {
                        mimeType: p.mime || 'image/png',
                        data: fs.readFileSync(p.path).toString('base64'),
                      },
                    })
                  }
                }
              } catch {
                // 读图失败仍保留文本路径
              }
            }
          }
        } else if (p.type === 'region_edit') {
          parts.push({ text: formatRegionEditPrompt(p) })
          if (!skipInline) {
            const preScaled = inlineImageMap?.get(p.annotatedPath)
            if (preScaled) {
              parts.push({ inlineData: { mimeType: preScaled.mimeType, data: preScaled.data } })
            } else if (inlineImageMap === undefined) {
              try {
                if (fs.existsSync(p.annotatedPath)) {
                  const stat = fs.statSync(p.annotatedPath)
                  if (stat.size > 0 && stat.size <= 4 * 1024 * 1024) {
                    const ext = path.extname(p.annotatedPath).toLowerCase()
                    const mimeType = ext === '.jpg' || ext === '.jpeg'
                      ? 'image/jpeg'
                      : ext === '.webp'
                        ? 'image/webp'
                        : 'image/png'
                    parts.push({
                      inlineData: {
                        mimeType,
                        data: fs.readFileSync(p.annotatedPath).toString('base64'),
                      },
                    })
                  }
                }
              } catch {
                // 读图失败仍保留结构化坐标文本
              }
            }
          }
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

function normalizeGeminiBaseUrl(raw?: string): string | undefined {
  const clean = raw?.trim().replace(/\/+$/, '')
  if (!clean || clean === 'https://generativelanguage.googleapis.com') return undefined
  return clean
}

export class GeminiAdapter implements LlmAdapter {
  readonly id = 'gemini' as const

  async discoverModels(apiKey: string, baseUrl?: string): Promise<{ ok: boolean; models: ModelInfo[]; error?: string }> {
    const cleanKey = apiKey.trim()
    if (!cleanKey) return { ok: false, models: [], error: '请先填写 API Key' }
    const customBase = normalizeGeminiBaseUrl(baseUrl)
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
    const customBase = normalizeGeminiBaseUrl(input.baseUrl)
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

    const config: Record<string, unknown> = {
      systemInstruction: input.systemPrompt,
      abortSignal: input.signal,
    }
    if (input.tools.length > 0) {
      config.tools = [
        {
          functionDeclarations: input.tools.map(t => ({
            name: t.name,
            description: t.description,
            parametersJsonSchema: t.parameters,
          })),
        },
      ]
    }

    const stream = await ai.models.generateContentStream({
      model: input.model || 'gemini-carbon',
      contents,
      config,
    })

    for await (const chunk of stream) {
      if (input.signal.aborted) break

      if (chunk.usageMetadata) {
        yield {
          type: 'usage',
          promptTokens: chunk.usageMetadata.promptTokenCount,
          completionTokens: chunk.usageMetadata.candidatesTokenCount,
          totalTokens: chunk.usageMetadata.totalTokenCount,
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
