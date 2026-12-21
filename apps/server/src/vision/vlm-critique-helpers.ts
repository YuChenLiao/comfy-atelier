import fs from 'node:fs'
import type {
  ProgrammaticCritiqueReport,
  VlmCritiqueDefect,
  VlmCritiqueReport,
  VlmCritiqueTweak,
} from '@atelier/shared'

export function normalizeGeminiBaseUrl(raw?: string): string | undefined {
  const trimmed = raw?.trim().replace(/\/+$/, '')
  if (!trimmed || trimmed === 'https://generativelanguage.googleapis.com') return undefined
  return trimmed.replace(/\/(v1beta|v1)$/i, '')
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
