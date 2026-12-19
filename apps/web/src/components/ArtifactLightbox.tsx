import { X, Star, RefreshCw } from 'lucide-react'
import type { RunArtifact, RunStatusDto } from '@atelier/shared'
import { api } from '../api/client.js'

interface ArtifactLightboxProps {
  artifact: RunArtifact
  run: RunStatusDto
  disabled?: boolean
  onClose: () => void
  onStarToggle: (promptId: string, starred: boolean) => void
  onRerun: (artifact: RunArtifact) => void
}

export function ArtifactLightbox({
  artifact,
  run,
  disabled,
  onClose,
  onStarToggle,
  onRerun,
}: ArtifactLightboxProps) {
  const vars = run.vars ?? {}
  const promptText = typeof vars.prompt === 'string' ? vars.prompt : ''
  const negativeText = typeof vars.negative_prompt === 'string' ? vars.negative_prompt : ''

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-white/[0.1] bg-[#12141a] shadow-2xl md:flex-row"
        onClick={e => e.stopPropagation()}
      >
        {/* 左侧大图 */}
        <div className="flex flex-1 items-center justify-center bg-[#090a0d] p-4">
          <img
            src={api.mediaUrl(artifact.path)}
            alt={artifact.path}
            className="max-h-[78vh] max-w-full rounded-lg object-contain"
          />
        </div>

        {/* 右侧参数抽屉 */}
        <div className="flex w-full shrink-0 flex-col border-t border-white/[0.08] p-4 md:w-80 md:border-l md:border-t-0">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-zinc-100">作品详情</h3>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1 text-zinc-400 hover:bg-white/[0.08] hover:text-zinc-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 space-y-3 overflow-y-auto pr-1 text-xs">
            <div>
              <div className="mb-1 text-[11px] text-zinc-500">工作流</div>
              <div className="rounded-lg bg-white/[0.04] px-2.5 py-1.5 font-mono text-zinc-200">
                {run.workflowId || 'unknown'}
              </div>
            </div>

            {(artifact.width || artifact.height) && (
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-lg bg-white/[0.04] px-2.5 py-1.5">
                  <div className="text-[10px] text-zinc-500">分辨率</div>
                  <div className="text-zinc-200">{artifact.width} × {artifact.height}</div>
                </div>
                {vars.seed !== undefined && (
                  <div className="rounded-lg bg-white/[0.04] px-2.5 py-1.5">
                    <div className="text-[10px] text-zinc-500">Seed</div>
                    <div className="truncate font-mono text-zinc-200">{String(vars.seed)}</div>
                  </div>
                )}
              </div>
            )}

            {promptText && (
              <div>
                <div className="mb-1 text-[11px] text-zinc-500">正向提示词</div>
                <div className="whitespace-pre-wrap rounded-lg bg-white/[0.04] p-2.5 leading-relaxed text-zinc-200">
                  {promptText}
                </div>
              </div>
            )}

            {negativeText && (
              <div>
                <div className="mb-1 text-[11px] text-zinc-500">负向提示词</div>
                <div className="whitespace-pre-wrap rounded-lg bg-white/[0.04] p-2.5 leading-relaxed text-zinc-400">
                  {negativeText}
                </div>
              </div>
            )}

            <div>
              <div className="mb-1 text-[11px] text-zinc-500">文件路径</div>
              <div className="break-all rounded-lg bg-white/[0.03] px-2.5 py-1.5 font-mono text-[10px] text-zinc-400">
                {artifact.path}
              </div>
            </div>
          </div>

          <div className="mt-4 flex gap-2 border-t border-white/[0.07] pt-3">
            <button
              type="button"
              onClick={() => onStarToggle(run.promptId, !run.starred)}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition ${
                run.starred
                  ? 'border-amber-400/40 bg-amber-400/15 text-amber-200'
                  : 'border-white/[0.1] bg-white/[0.04] text-zinc-200 hover:bg-white/[0.08]'
              }`}
            >
              <Star className={`h-3.5 w-3.5 ${run.starred ? 'fill-amber-300' : ''}`} />
              {run.starred ? '已收藏' : '星标收藏'}
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                if (disabled) return
                onRerun(artifact)
                onClose()
              }}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-amber-400 px-3 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-45"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              换种重跑
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
