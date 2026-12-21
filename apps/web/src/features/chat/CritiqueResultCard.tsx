import { useState } from 'react'
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, Eye, ShieldAlert, Sparkles } from 'lucide-react'
import type {
  ImageCritiqueResult,
  ProgrammaticCritiqueReport,
  ProgrammaticImageFlag,
  ProgrammaticVerdict,
  ToolResultPart,
  VlmCritiqueReport,
} from '@atelier/shared'

export interface ParsedCritiqueResult {
  callId: string
  result: ImageCritiqueResult
}

const VALID_VERDICTS = new Set<string>(['pass', 'warn', 'fail'])

const VERDICT_META: Record<ProgrammaticVerdict, { label: string; badgeClass: string }> = {
  pass: {
    label: '通过',
    badgeClass: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  },
  warn: {
    label: '预警',
    badgeClass: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300',
  },
  fail: {
    label: '废图拦截',
    badgeClass: 'border-rose-500/35 bg-rose-500/15 text-rose-700 dark:text-rose-300',
  },
}

const SEVERITY_LABELS: Record<'minor' | 'major' | 'critical', { label: string; cls: string }> = {
  minor: { label: '轻微', cls: 'bg-slate-500/15 text-[var(--at-ink-secondary)]' },
  major: { label: '明显', cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300' },
  critical: { label: '严重', cls: 'bg-rose-500/15 text-rose-700 dark:text-rose-300' },
}

export function parseCritiqueToolResult(part: ToolResultPart): ParsedCritiqueResult | null {
  if (part.name !== 'atelier_critique_image' || part.isError) return null
  if (!part.result || typeof part.result !== 'object' || Array.isArray(part.result)) return null
  const obj = part.result as Record<string, unknown>
  if (obj.ok !== true) return null
  if (!obj.programmatic || typeof obj.programmatic !== 'object' || Array.isArray(obj.programmatic)) return null
  const prog = obj.programmatic as Record<string, unknown>
  if (typeof prog.verdict !== 'string' || !VALID_VERDICTS.has(prog.verdict)) return null

  const rawFlags = Array.isArray(prog.flags) ? prog.flags : []
  const flags: ProgrammaticImageFlag[] = rawFlags
    .filter((f): f is Record<string, unknown> => Boolean(f && typeof f === 'object' && !Array.isArray(f)))
    .map((f): ProgrammaticImageFlag => ({
      code: (typeof f.code === 'string' ? f.code : 'corrupt_file') as ProgrammaticImageFlag['code'],
      severity: f.severity === 'fail' || f.severity === 'warn' || f.severity === 'info' ? f.severity : 'warn',
      message: typeof f.message === 'string' ? f.message : '',
    }))
    .filter(f => f.message !== '')

  const finiteNum = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)
  let rawMetrics: ProgrammaticCritiqueReport['metrics'] = null
  if (prog.metrics && typeof prog.metrics === 'object' && !Array.isArray(prog.metrics)) {
    const rm = prog.metrics as Record<string, unknown>
    if (typeof rm.width === 'number' && Number.isFinite(rm.width) && typeof rm.height === 'number' && Number.isFinite(rm.height)) {
      rawMetrics = {
        width: rm.width,
        height: rm.height,
        format: typeof rm.format === 'string' ? rm.format : 'unknown',
        bytes: finiteNum(rm.bytes),
        entropy: finiteNum(rm.entropy),
        sharpness: finiteNum(rm.sharpness),
        meanLuma: finiteNum(rm.meanLuma),
        contrastStdev: finiteNum(rm.contrastStdev),
        highlightClipRatio: finiteNum(rm.highlightClipRatio),
        shadowClipRatio: finiteNum(rm.shadowClipRatio),
        oversaturatedRatio: finiteNum(rm.oversaturatedRatio),
        isOpaque: typeof rm.isOpaque === 'boolean' ? rm.isOpaque : true,
        actualAspect: finiteNum(rm.actualAspect, rm.height > 0 ? rm.width / rm.height : 1),
      }
    }
  }

  let vlm: VlmCritiqueReport | undefined
  if (obj.vlm && typeof obj.vlm === 'object' && !Array.isArray(obj.vlm)) {
    const rawVlm = obj.vlm as Record<string, unknown>
    const defects = Array.isArray(rawVlm.defects)
      ? rawVlm.defects
          .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === 'object' && !Array.isArray(d)))
          .map(d => ({
            area: typeof d.area === 'string' ? d.area : '画面',
            severity: (d.severity === 'critical' || d.severity === 'major' || d.severity === 'minor' ? d.severity : 'minor') as 'minor' | 'major' | 'critical',
            description: typeof d.description === 'string' ? d.description : '',
          }))
          .filter(d => d.description !== '')
      : []
    const suggestedTweaks = Array.isArray(rawVlm.suggestedTweaks)
      ? rawVlm.suggestedTweaks
          .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object' && !Array.isArray(t)))
          .map(t => ({
            param: typeof t.param === 'string' ? t.param : 'prompt',
            suggestion: typeof t.suggestion === 'string' ? t.suggestion : '',
          }))
          .filter(t => t.suggestion !== '')
      : []
    vlm = {
      overallScore: typeof rawVlm.overallScore === 'number' && Number.isFinite(rawVlm.overallScore) ? rawVlm.overallScore : 5,
      matchesPrompt: typeof rawVlm.matchesPrompt === 'boolean' ? rawVlm.matchesPrompt : true,
      summary: typeof rawVlm.summary === 'string' ? rawVlm.summary : '',
      defects,
      suggestedTweaks,
    }
  }

  return {
    callId: part.callId,
    result: {
      ok: true,
      ...(typeof obj.assetId === 'string' ? { assetId: obj.assetId } : {}),
      ...(typeof obj.promptId === 'string' ? { promptId: obj.promptId } : {}),
      ...(typeof obj.uploadId === 'string' ? { uploadId: obj.uploadId } : {}),
      ...(typeof obj.workflowId === 'string' ? { workflowId: obj.workflowId } : {}),
      programmatic: {
        verdict: prog.verdict as ProgrammaticVerdict,
        metrics: rawMetrics,
        flags,
      },
      shortCircuited: Boolean(obj.shortCircuited),
      ...(vlm ? { vlm } : {}),
      ...(obj.vlmProvider === 'deepseek' || obj.vlmProvider === 'gemini' ? { vlmProvider: obj.vlmProvider } : {}),
      ...(typeof obj.vlmModel === 'string' ? { vlmModel: obj.vlmModel } : {}),
      ...(typeof obj.degradedReason === 'string' && obj.degradedReason.trim()
        ? { degradedReason: obj.degradedReason.trim() }
        : {}),
      tookMs: typeof obj.tookMs === 'number' && Number.isFinite(obj.tookMs) ? Math.round(obj.tookMs) : 0,
    },
  }
}

interface CritiqueResultCardProps {
  critique: ParsedCritiqueResult
  defaultOpen?: boolean
}

export function CritiqueResultCard({ critique, defaultOpen = false }: CritiqueResultCardProps) {
  const [open, setOpen] = useState(defaultOpen)
  const { result } = critique
  const { programmatic, vlm, shortCircuited, degradedReason, tookMs } = result
  const verdictMeta = VERDICT_META[programmatic.verdict]
  const m = programmatic.metrics

  return (
    <div className="mb-2 rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] text-xs">
      <button
        type="button"
        onClick={() => setOpen(v => !v)}
        aria-expanded={open}
        className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-[11px] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]"
      >
        {open ? <ChevronDown className="h-3 w-3 shrink-0" /> : <ChevronRight className="h-3 w-3 shrink-0" />}
        <Eye className="h-3 w-3 shrink-0 text-[var(--at-accent)]" />
        <span className="font-medium text-[var(--at-ink)]">视觉审图</span>
        <span className={`inline-flex items-center gap-0.5 rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${verdictMeta.badgeClass}`}>
          {programmatic.verdict === 'fail' ? (
            <ShieldAlert className="h-2.5 w-2.5" />
          ) : programmatic.verdict === 'warn' ? (
            <AlertTriangle className="h-2.5 w-2.5" />
          ) : (
            <CheckCircle2 className="h-2.5 w-2.5" />
          )}
          {verdictMeta.label}
        </span>
        {vlm ? (
          <span className="inline-flex items-center gap-0.5 rounded bg-[var(--at-accent-soft)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--at-accent)]">
            <Sparkles className="h-2.5 w-2.5" />
            {vlm.overallScore}/10
          </span>
        ) : shortCircuited ? (
          <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] text-rose-700 dark:text-rose-300">
            程序短路 · 0 VLM Token
          </span>
        ) : (
          <span className="rounded bg-[var(--at-surface)] px-1.5 py-0.5 text-[10px] text-[var(--at-ink-muted)]">
            仅程序分析
          </span>
        )}
        <span className="ml-auto shrink-0 font-mono text-[10px] text-[var(--at-ink-muted)]">
          {tookMs}ms
        </span>
      </button>

      {open && (
        <div className="space-y-2 border-t border-[var(--at-border)] px-2.5 py-2 text-[11px]">
          {m && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-[var(--at-border)] bg-[var(--at-surface)] px-2 py-1.5 font-mono text-[10px] text-[var(--at-ink-secondary)]">
              <span>{m.width}×{m.height}</span>
              <span>锐度 {m.sharpness}</span>
              <span>熵值 {m.entropy}</span>
              <span>亮度 {m.meanLuma}</span>
              {m.oversaturatedRatio > 0.05 && <span>过饱和 {Math.round(m.oversaturatedRatio * 100)}%</span>}
            </div>
          )}

          {programmatic.flags.length > 0 && (
            <div className="space-y-1">
              {programmatic.flags.map((flag: ProgrammaticImageFlag, i: number) => (
                <div
                  key={`${flag.code}-${i}`}
                  className={`flex items-start gap-1.5 rounded-md border px-2 py-1 ${
                    flag.severity === 'fail'
                      ? 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                      : 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                  }`}
                >
                  <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                  <span>{flag.message}</span>
                </div>
              ))}
            </div>
          )}

          {shortCircuited && (
            <div className="rounded-md border border-rose-500/30 bg-rose-500/10 px-2 py-1.5 text-rose-700 dark:text-rose-300">
              Stage 1 程序预检已确认图像存在硬性异常，已自动短路跳过 VLM 调用（节省 Token）。
            </div>
          )}

          {degradedReason && !shortCircuited && !vlm && (
            <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1.5 text-amber-700 dark:text-amber-300">
              VLM 审图降级：{degradedReason}
            </div>
          )}

          {vlm && (
            <div className="space-y-2 rounded-md border border-[var(--at-border)] bg-[var(--at-surface)] p-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-[var(--at-ink)]">多模态评审（{vlm.overallScore}/10）</span>
                {(result.vlmProvider || result.vlmModel) && (
                  <span className="font-mono text-[10px] text-[var(--at-ink-muted)]">
                    {[result.vlmProvider, result.vlmModel].filter(Boolean).join('/')}
                  </span>
                )}
              </div>
              {vlm.summary && <p className="leading-relaxed text-[var(--at-ink-secondary)]">{vlm.summary}</p>}

              {vlm.defects.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[10px] font-medium text-[var(--at-ink-muted)]">发现缺陷</div>
                  {vlm.defects.map((d, i) => {
                    const sev = SEVERITY_LABELS[d.severity] ?? SEVERITY_LABELS.minor
                    return (
                      <div key={i} className="flex items-start gap-1.5 text-[var(--at-ink-secondary)]">
                        <span className={`shrink-0 rounded px-1 py-0.5 text-[9px] font-medium ${sev.cls}`}>
                          {sev.label}
                        </span>
                        <span className="shrink-0 font-medium text-[var(--at-ink)]">{d.area}</span>
                        <span>{d.description}</span>
                      </div>
                    )
                  })}
                </div>
              )}

              {vlm.suggestedTweaks.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[10px] font-medium text-[var(--at-ink-muted)]">参数调整建议</div>
                  {vlm.suggestedTweaks.map((tw, i) => (
                    <div key={i} className="rounded bg-[var(--at-elevated)] px-2 py-1 text-[var(--at-ink-secondary)]">
                      <span className="font-mono font-medium text-[var(--at-accent)]">{tw.param}</span>
                      <span className="mx-1 text-[var(--at-ink-muted)]">→</span>
                      <span className="text-[var(--at-ink)]">{tw.suggestion}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
