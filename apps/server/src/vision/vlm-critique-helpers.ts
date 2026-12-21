import fs from 'node:fs'
import type {
  AssetItemDto,
  ProgrammaticCritiqueReport,
  RunStatusDto,
  VlmCritiqueDefect,
  VlmCritiqueReport,
  VlmCritiqueTweak,
} from '@atelier/shared'
import { normalizeCustomGeminiBaseUrl } from '../llm/llm-target.js'
import { detectImageType } from '../workbench/image-upload.js'

export { normalizeCustomGeminiBaseUrl as normalizeGeminiBaseUrl }

export interface AuthorizedRunArtifactResult {
  ok: true
  filePath: string
  assetId?: string
  workflowId?: string
  positivePrompt?: string
  negativePrompt?: string
  vars?: Record<string, unknown>
}

export interface AuthorizedRunArtifactError {
  ok: false
  status: 400 | 403
  message: string
}

/**
 * Single source of truth for resolving an authorized image artifact from a
 * `promptId` + `artifactIndex`, enforcing trash rejection, image kind check,
 * root path authorization, and magic-byte verification.
 */
export async function resolveAuthorizedRunArtifactImage(
  deps: {
    workbench: {
      getRunStatus: (promptId: string) => Promise<RunStatusDto | null>
      isAuthorizedPath: (filePath: string) => boolean
    }
    assets?: {
      listAllByPromptId?: (promptId: string) => Promise<AssetItemDto[]>
      listByPromptId: (promptId: string) => Promise<AssetItemDto[]>
    }
  },
  input: {
    promptId: string
    artifactIndex?: number
    fallbackToFirstOnOob?: boolean
    preferAssetsLookup?: boolean
    requireFileExists?: boolean
  },
): Promise<AuthorizedRunArtifactResult | AuthorizedRunArtifactError> {
  const pid = input.promptId.trim()
  const idx = input.artifactIndex ?? 0
  const runStatus = await deps.workbench.getRunStatus(pid)
  const artifacts = runStatus?.artifacts ?? []
  const safeIdx = Math.max(0, Math.floor(idx))
  const artifact = input.fallbackToFirstOnOob
    ? (artifacts[safeIdx] ?? artifacts[0])
    : (idx >= 0 && idx < artifacts.length ? artifacts[idx] : undefined)

  let allForPrompt: AssetItemDto[] = []
  if (deps.assets) {
    allForPrompt = typeof deps.assets.listAllByPromptId === 'function'
      ? await deps.assets.listAllByPromptId(pid)
      : await deps.assets.listByPromptId(pid)
    if (input.preferAssetsLookup && !artifact?.path) {
      const picked = allForPrompt[safeIdx] ?? (input.fallbackToFirstOnOob ? allForPrompt[0] : undefined)
      if (picked) {
        if (picked.trashedAt) return { ok: false, status: 400, message: '引用的资产已移入回收站，拒绝读取' }
        if (picked.kind !== 'image') return { ok: false, status: 400, message: '仅支持图像类型的资产产物' }
        if (!deps.workbench.isAuthorizedPath(picked.filePath)) {
          return { ok: false, status: 403, message: '拒绝读取未授权路径内的图像' }
        }
        return {
          ok: true,
          filePath: picked.filePath,
          assetId: picked.id,
          ...(picked.workflowId ? { workflowId: picked.workflowId } : {}),
          ...(picked.positivePrompt ? { positivePrompt: picked.positivePrompt } : {}),
          ...(picked.negativePrompt ? { negativePrompt: picked.negativePrompt } : {}),
          ...(picked.vars ? { vars: picked.vars } : {}),
        }
      }
    }
  }
  if (!artifact?.path) {
    return { ok: false, status: 400, message: `任务 ${pid} 的第 ${idx + 1} 张产物不存在或已越界。` }
  }

  const matched = allForPrompt.find(a => a.filePath === artifact.path)
  if (matched?.trashedAt) {
    return { ok: false, status: 400, message: '该产物已移入回收站，拒绝读取。' }
  }
  if (matched && matched.kind !== 'image') {
    return { ok: false, status: 400, message: '仅支持图像类型的任务产物。' }
  }
  if (!deps.workbench.isAuthorizedPath(artifact.path) || (input.requireFileExists && !fs.existsSync(artifact.path))) {
    return { ok: false, status: 403, message: '产物路径未通过授权校验或文件不存在。' }
  }
  if (!matched || input.requireFileExists) {
    const head = readFileHeadBytes(artifact.path, 64)
    if (!head || !detectImageType(head)) {
      return { ok: false, status: 400, message: '该任务产物不是受支持的图像文件。' }
    }
  }

  return {
    ok: true,
    filePath: artifact.path,
    ...(matched ? { assetId: matched.id } : {}),
    ...(runStatus?.workflowId ? { workflowId: runStatus.workflowId } : {}),
    ...(matched?.positivePrompt ? { positivePrompt: matched.positivePrompt } : {}),
    ...(matched?.negativePrompt ? { negativePrompt: matched.negativePrompt } : {}),
    ...(runStatus?.vars ? { vars: runStatus.vars } : {}),
  }
}

export function extractNumericVar(vars: Record<string, unknown>, keys: string[]): number | undefined {
  for (const k of keys) {
    const val = vars[k]
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) return val
    if (typeof val === 'string') {
      const n = Number(val)
      if (Number.isFinite(n) && n > 0) return n
    }
  }
  return undefined
}

export function readFileHeadBytes(filePath: string, maxBytes = 64): Buffer | null {
  let fd: number | null = null
  try {
    const stat = fs.statSync(filePath)
    if (!stat.isFile() || stat.size <= 0) return null
    const len = Math.min(maxBytes, stat.size)
    const buf = Buffer.alloc(len)
    fd = fs.openSync(filePath, 'r')
    const bytesRead = fs.readSync(fd, buf, 0, len, 0)
    return buf.subarray(0, bytesRead)
  } catch {
    return null
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd) } catch { /* ignore */ }
    }
  }
}

export function buildCritiquePrompt(
  expectedPrompt: string | undefined,
  workflowId: string | undefined,
  programmatic: ProgrammaticCritiqueReport,
): string {
  return [
    '你是专业的 AI 绘画视觉质检师。请结合图像画面与下方程序预检指标，给出客观、精炼的结构化 JSON 审图报告。',
    '严禁输出 Markdown 代码块以外的多余解释，必须返回合法 JSON 对象，字段如下：',
    '{',
    '  "overallScore": 1到10的数字（可带0.5小数）,',
    '  "matchesPrompt": true或false,',
    '  "summary": "一句到两句中文总体评价",',
    '  "defects": [{"area": "手部/面部/构图/光影/文字/背景/风格等", "severity": "minor|major|critical", "description": "具体问题描述"}],',
    '  "suggestedTweaks": [{"param": "prompt|negative_prompt|cfg|steps|denoise|seed|workflow", "suggestion": "可执行的具体修改建议"}]',
    '}',
    workflowId ? `工作流：${workflowId}` : '',
    expectedPrompt ? `期望提示词：${expectedPrompt}` : '',
    `程序前置体检结果：${JSON.stringify(programmatic)}`,
  ].filter(Boolean).join('\n')
}

export function parseVlmJson(rawText: string): VlmCritiqueReport {
  const withoutThink = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
  const stripped = withoutThink
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim()
  const start = stripped.indexOf('{')
  const end = stripped.lastIndexOf('}')
  const candidate = start >= 0 && end > start ? stripped.slice(start, end + 1) : stripped
  const parsed: unknown = JSON.parse(candidate)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('VLM 返回内容不是合法 JSON 对象')
  }
  const obj = parsed as Record<string, unknown>

  const rawScore = typeof obj.overallScore === 'number'
    ? obj.overallScore
    : typeof obj.overallScore === 'string' && obj.overallScore.trim() !== ''
      ? Number(obj.overallScore)
      : Number.NaN
  const overallScore = Number.isFinite(rawScore)
    ? Math.max(1, Math.min(10, Math.round(rawScore * 10) / 10))
    : 5
  const matchesPrompt = typeof obj.matchesPrompt === 'boolean' ? obj.matchesPrompt : true
  const summary = typeof obj.summary === 'string' && obj.summary.trim()
    ? obj.summary.trim().slice(0, 400)
    : '已完成多模态审图。'

  const defects: VlmCritiqueDefect[] = Array.isArray(obj.defects)
    ? obj.defects
        .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === 'object' && !Array.isArray(d)))
        .map((d): VlmCritiqueDefect => ({
          area: typeof d.area === 'string' && d.area.trim() ? d.area.trim().slice(0, 40) : '画面',
          severity: d.severity === 'critical' || d.severity === 'major' || d.severity === 'minor'
            ? d.severity
            : 'minor',
          description: typeof d.description === 'string' ? d.description.trim().slice(0, 200) : '',
        }))
        .filter(d => d.description !== '')
        .slice(0, 8)
    : []

  const suggestedTweaks: VlmCritiqueTweak[] = Array.isArray(obj.suggestedTweaks)
    ? obj.suggestedTweaks
        .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object' && !Array.isArray(t)))
        .map((t): VlmCritiqueTweak => ({
          param: typeof t.param === 'string' && t.param.trim() ? t.param.trim().slice(0, 40) : 'prompt',
          suggestion: typeof t.suggestion === 'string' ? t.suggestion.trim().slice(0, 240) : '',
        }))
        .filter(t => t.suggestion !== '')
        .slice(0, 6)
    : []

  return { overallScore, matchesPrompt, summary, defects, suggestedTweaks }
}

export function combineSignal(outer?: AbortSignal, timeoutMs = 30_000): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs)
  return outer ? AbortSignal.any([outer, timeout]) : timeout
}

export interface OpenAiCompatExtractResult {
  content: string
  reasoning: string
  refusal: string
  finishReason?: string
}

export function extractTextContent(raw: unknown): string {
  if (typeof raw === 'string') return raw
  if (Array.isArray(raw)) {
    return raw
      .map(part => {
        if (typeof part === 'string') return part
        if (part && typeof part === 'object' && 'text' in part && typeof (part as { text?: unknown }).text === 'string') {
          return (part as { text: string }).text
        }
        return ''
      })
      .join('')
  }
  return ''
}

export function parseOpenAiCompatResponse(
  rawBody: string,
  contentType?: string | null,
): OpenAiCompatExtractResult {
  const trimmed = rawBody.trim()
  const isSse = (contentType ?? '').toLowerCase().includes('text/event-stream')
    || trimmed.startsWith('data:')

  if (isSse) {
    let content = ''
    let reasoning = ''
    let refusal = ''
    let finishReason: string | undefined

    for (const line of rawBody.split(/\r?\n/)) {
      const t = line.trim()
      if (!t.startsWith('data:')) continue
      const data = t.slice(5).trim()
      if (!data || data === '[DONE]') continue
      let parsed: {
        choices?: Array<{
          finish_reason?: string | null
          delta?: {
            content?: unknown
            reasoning_content?: unknown
            reasoning?: unknown
            refusal?: unknown
          }
        }>
      }
      try {
        parsed = JSON.parse(data)
      } catch {
        continue
      }
      const choice = parsed.choices?.[0]
      if (!choice) continue
      if (typeof choice.finish_reason === 'string' && choice.finish_reason) {
        finishReason = choice.finish_reason
      }
      const delta = choice.delta
      if (!delta) continue
      content += extractTextContent(delta.content)
      reasoning += extractTextContent(delta.reasoning_content ?? delta.reasoning)
      refusal += extractTextContent(delta.refusal)
    }

    return { content, reasoning, refusal, ...(finishReason ? { finishReason } : {}) }
  }

  const json = JSON.parse(rawBody) as {
    choices?: Array<{
      finish_reason?: string | null
      message?: {
        content?: unknown
        reasoning_content?: unknown
        reasoning?: unknown
        refusal?: unknown
      }
    }>
  }
  const choice = json.choices?.[0]
  const msg = choice?.message
  const finishReason = typeof choice?.finish_reason === 'string' && choice.finish_reason
    ? choice.finish_reason
    : undefined
  return {
    content: extractTextContent(msg?.content),
    reasoning: extractTextContent(msg?.reasoning_content ?? msg?.reasoning),
    refusal: extractTextContent(msg?.refusal),
    ...(finishReason ? { finishReason } : {}),
  }
}

export function formatEmptyVlmReason(extracted: OpenAiCompatExtractResult): string {
  if (extracted.refusal.trim()) {
    return `视觉模型拒绝审图：${extracted.refusal.trim().slice(0, 160)}`
  }
  if (extracted.finishReason === 'length' && extracted.reasoning.trim()) {
    return '视觉模型思考过程耗尽输出上限（finish_reason=length），未输出审图 JSON'
  }
  if (extracted.finishReason) {
    return `视觉模型返回空内容（finish_reason=${extracted.finishReason}${extracted.reasoning.trim() ? '，仅返回思考过程' : ''}）`
  }
  return '视觉模型返回空内容'
}
