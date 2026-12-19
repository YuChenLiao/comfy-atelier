import { useEffect, useState } from 'react'
import { AlertCircle, CheckCircle2, Loader2, Maximize2, RefreshCw, Star } from 'lucide-react'
import type { GenerationRunDto, RunArtifact, RunStatusDto } from '@atelier/shared'
import { api } from '../api/client.js'

interface GenerationRunCardProps {
  promptId: string
  initialRun?: GenerationRunDto
  disabled?: boolean
  onOpenLightbox: (artifact: RunArtifact, run: RunStatusDto) => void
  onRerun: (artifact: RunArtifact) => void
  onStarToggle: (promptId: string, starred: boolean) => void
}

const TERMINAL = new Set(['done', 'failed', 'cancelled'])

export function GenerationRunCard({
  promptId,
  initialRun,
  disabled,
  onOpenLightbox,
  onRerun,
  onStarToggle,
}: GenerationRunCardProps) {
  const [status, setStatus] = useState<RunStatusDto>({
    promptId,
    state: initialRun?.state ?? 'queued',
    artifacts: initialRun?.artifacts,
    error: initialRun?.error ?? undefined,
    starred: initialRun?.starred ?? false,
    workflowId: initialRun?.workflowId,
    vars: initialRun?.vars,
  })
  const [previewSeq, setPreviewSeq] = useState<number | undefined>(undefined)

  useEffect(() => {
    if (initialRun && TERMINAL.has(initialRun.state) && (initialRun.artifacts?.length ?? 0) > 0) {
      setStatus(prev => ({
        ...prev,
        state: initialRun.state,
        artifacts: initialRun.artifacts,
        starred: initialRun.starred,
        workflowId: initialRun.workflowId,
        vars: initialRun.vars,
      }))
      return
    }

    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined

    const poll = async (): Promise<void> => {
      try {
        const next = await api.getRunStatus(promptId)
        if (cancelled) return
        setStatus(prev => ({ ...prev, ...next }))
        if (next.previewSeq !== undefined && next.previewSeq !== previewSeq) {
          setPreviewSeq(next.previewSeq)
        }
        if (!TERMINAL.has(next.state)) {
          timer = setTimeout(poll, 1500)
        }
      } catch {
        if (!cancelled) timer = setTimeout(poll, 2500)
      }
    }

    void poll()
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [promptId])

  const pct = status.progress && status.progress.max > 0
    ? Math.min(100, Math.round((status.progress.value / status.progress.max) * 100))
    : undefined

  const isActive = status.state === 'queued' || status.state === 'running'
  const artifacts = status.artifacts ?? []

  return (
    <div className="my-2 overflow-hidden rounded-xl border border-white/[0.09] bg-[#14171f] shadow-lg">
      {/* 头部状态条 */}
      <div className="flex items-center justify-between border-b border-white/[0.06] px-3 py-2 text-[11px]">
        <div className="flex items-center gap-2 text-zinc-300">
          {isActive ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-300" />
          ) : status.state === 'done' ? (
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
          ) : (
            <AlertCircle className="h-3.5 w-3.5 text-rose-400" />
          )}
          <span className="font-medium">
            {status.workflowId ? status.workflowId : 'ComfyUI 出图任务'}
          </span>
          <span className="text-zinc-500">
            {status.state === 'queued' && (status.queuePosition ? `排队第 ${status.queuePosition}` : '排队中…')}
            {status.state === 'running' && (pct !== undefined ? `采样 ${pct}% (${status.progress?.value}/${status.progress?.max})` : '生成中…')}
            {status.state === 'done' && `已完成 · ${artifacts.length} 张产物`}
            {status.state === 'failed' && '执行失败'}
            {status.state === 'cancelled' && '已取消'}
            {status.state === 'unknown' && '状态待确认'}
          </span>
        </div>

        <span className="font-mono text-[10px] text-zinc-600">{promptId.slice(0, 8)}</span>
      </div>

      {/* 采样进度条 */}
      {isActive && (
        <div className="h-1 w-full bg-white/[0.05]">
          <div
            className="h-full bg-gradient-to-r from-amber-400 to-orange-400 transition-all duration-300"
            style={{ width: `${pct ?? 12}%` }}
          />
        </div>
      )}

      {/* 内容区：潜空间实时帧 or 高清成图网格 */}
      <div className="p-3">
        {artifacts.length > 0 ? (
          <div className={`grid gap-2 ${artifacts.length === 1 ? 'grid-cols-1 max-w-md' : 'grid-cols-2'}`}>
            {artifacts.map(art => (
              <div
                key={art.path}
                className="group relative overflow-hidden rounded-lg border border-white/[0.07] bg-black/40"
              >
                <img
                  src={api.mediaUrl(art.path)}
                  alt={art.path}
                  onClick={() => onOpenLightbox(art, status)}
                  className="max-h-[420px] w-full cursor-zoom-in object-contain transition duration-200 group-hover:scale-[1.01]"
                />
                <div className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/80 via-black/40 to-transparent px-2.5 pb-2 pt-6 opacity-0 transition group-hover:opacity-100">
                  <span className="text-[10px] text-zinc-300">
                    {art.width && art.height ? `${art.width}×${art.height}` : ''}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      title={status.starred ? '取消星标收藏' : '星标收藏（沉淀好图配方）'}
                      onClick={async e => {
                        e.stopPropagation()
                        const nextStar = !status.starred
                        setStatus(prev => ({ ...prev, starred: nextStar }))
                        onStarToggle(promptId, nextStar)
                      }}
                      className={`rounded-md p-1.5 backdrop-blur transition ${
                        status.starred
                          ? 'bg-amber-400/25 text-amber-300'
                          : 'bg-black/50 text-zinc-200 hover:bg-black/75'
                      }`}
                    >
                      <Star className={`h-3.5 w-3.5 ${status.starred ? 'fill-amber-300' : ''}`} />
                    </button>
                    <button
                      type="button"
                      title="同参换种重跑"
                      disabled={disabled}
                      onClick={e => {
                        e.stopPropagation()
                        if (disabled) return
                        onRerun(art)
                      }}
                      className="rounded-md bg-black/50 p-1.5 text-zinc-200 backdrop-blur transition hover:bg-black/75 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      title="放大查看"
                      onClick={e => {
                        e.stopPropagation()
                        onOpenLightbox(art, status)
                      }}
                      className="rounded-md bg-black/50 p-1.5 text-zinc-200 backdrop-blur transition hover:bg-black/75"
                    >
                      <Maximize2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : isActive && status.previewSeq !== undefined ? (
          <div className="relative max-w-sm overflow-hidden rounded-lg border border-amber-400/20 bg-black/60">
            <img
              src={api.previewUrl(promptId, status.previewSeq)}
              alt="实时潜空间预览"
              className="w-full object-contain opacity-95 transition-opacity"
            />
            <span className="absolute left-2 top-2 rounded bg-black/65 px-1.5 py-0.5 text-[10px] text-amber-200 backdrop-blur">
              实时潜空间预览
            </span>
          </div>
        ) : status.state === 'failed' ? (
          <div className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            {status.error?.message || 'ComfyUI 执行失败'}
          </div>
        ) : (
          <div className="flex h-28 items-center justify-center rounded-lg border border-dashed border-white/[0.08] bg-white/[0.02] text-xs text-zinc-500">
            {isActive ? '等待潜空间预览帧与成图返回…' : '暂无产物预览'}
          </div>
        )}
      </div>
    </div>
  )
}
