import {
  AlertCircle,
  Check,
  Loader2,
  Maximize2,
  MessageSquarePlus,
  RefreshCw,
  Square,
  Star,
} from 'lucide-react'
import type { RunArtifact, RunStatusDto } from '@atelier/shared'
import { api } from '../../api/client.js'
import { inferMediaKind } from './batch-grid.js'
import type { BatchDiffChip, BatchSlot } from './batch-grid.js'

interface BatchGridCellProps {
  slot: BatchSlot
  status?: RunStatusDto
  diffChips: readonly BatchDiffChip[]
  hiddenChipKeys?: ReadonlySet<string>
  selected: boolean
  pollError?: string
  isNotFound: boolean
  isCancelling: boolean
  isRechecking: boolean
  disabled?: boolean
  onToggleSelect: () => void
  onOpenLightbox: (artifact: RunArtifact, run: RunStatusDto) => void
  onToggleStar: (promptId: string) => void
  onRerun: (artifact: RunArtifact, promptId: string) => void
  onAddSingleToChat?: (promptId: string, artifact: RunArtifact) => void
  onCancel: (promptId: string) => void
  onRecheck: (promptId: string) => void
}

export function BatchGridCell({
  slot,
  status,
  diffChips,
  hiddenChipKeys,
  selected,
  pollError,
  isNotFound,
  isCancelling,
  isRechecking,
  disabled,
  onToggleSelect,
  onOpenLightbox,
  onToggleStar,
  onRerun,
  onAddSingleToChat,
  onCancel,
  onRecheck,
}: BatchGridCellProps) {
  const visibleChips = hiddenChipKeys && hiddenChipKeys.size > 0
    ? diffChips.filter(c => !hiddenChipKeys.has(c.key))
    : diffChips

  const artifacts = status?.artifacts && status.artifacts.length > 0
    ? status.artifacts
    : (slot.initialArtifacts ?? [])
  const primaryArt = artifacts[0]
  const state = !slot.ok && !slot.promptId ? 'failed' : (status?.state ?? 'queued')
  const isActive = Boolean(slot.promptId) && !isNotFound && (state === 'queued' || state === 'running')
  const pct = status?.progress && status.progress.max > 0
    ? Math.min(100, Math.round((status.progress.value / status.progress.max) * 100))
    : undefined
  const canSelect = Boolean(slot.promptId && primaryArt && state === 'done')
  const mediaKind = primaryArt ? inferMediaKind(primaryArt) : 'image'
  const isImage = mediaKind === 'image'

  const renderActionButtons = (overlay: boolean) => {
    if (!primaryArt || !status || !slot.promptId) return null
    const btnBase = overlay
      ? 'rounded bg-black/50 p-1 text-zinc-200 backdrop-blur transition hover:bg-black/75 disabled:opacity-40'
      : 'rounded border border-[var(--at-border)] bg-[var(--at-surface)] p-1 text-[var(--at-ink-secondary)] transition hover:text-[var(--at-accent)] disabled:opacity-40'
    return (
      <div className="flex items-center gap-1">
        <button
          type="button"
          title={status.starred ? '取消星标' : '星标收藏'}
          onClick={e => {
            e.stopPropagation()
            onToggleStar(slot.promptId!)
          }}
          className={
            status.starred
              ? (overlay ? 'rounded bg-amber-400/25 p-1 text-amber-300 backdrop-blur' : 'rounded border border-amber-500/35 bg-amber-500/15 p-1 text-amber-600 dark:text-amber-300')
              : btnBase
          }
        >
          <Star className={`h-3 w-3 ${status.starred ? 'fill-current' : ''}`} />
        </button>
        <button
          type="button"
          title="同参换种重跑"
          disabled={disabled}
          onClick={e => {
            e.stopPropagation()
            if (!disabled) onRerun(primaryArt, slot.promptId!)
          }}
          className={btnBase}
        >
          <RefreshCw className="h-3 w-3" />
        </button>
        {onAddSingleToChat && (
          <button
            type="button"
            title="加入对话（引用参数）"
            onClick={e => {
              e.stopPropagation()
              onAddSingleToChat(slot.promptId!, primaryArt)
            }}
            className={btnBase}
          >
            <MessageSquarePlus className="h-3 w-3" />
          </button>
        )}
        <button
          type="button"
          title="放大查看"
          onClick={e => {
            e.stopPropagation()
            onOpenLightbox(primaryArt, status)
          }}
          className={btnBase}
        >
          <Maximize2 className="h-3 w-3" />
        </button>
      </div>
    )
  }

  return (
    <div
      className={`flex flex-col overflow-hidden rounded-lg border bg-[var(--at-surface)] transition ${
        selected
          ? 'border-[var(--at-accent)] ring-2 ring-[var(--at-accent)]/30'
          : 'border-[var(--at-border)]'
      }`}
    >
      {/* 顶部槽位编号 + 差异参数标签 */}
      <div className="flex flex-wrap items-center gap-1 border-b border-[var(--at-border)] bg-[var(--at-elevated)]/65 px-2 py-1 text-[10px]">
        <span className="font-mono font-semibold text-[var(--at-ink-muted)]">#{slot.index + 1}</span>
        {visibleChips.slice(0, 4).map(chip => (
          <span
            key={`${chip.key}-${chip.value}`}
            title={`${chip.label}: ${chip.fullValue}`}
            className="inline-flex max-w-full items-center gap-0.5 truncate rounded bg-[var(--at-surface)] px-1.5 py-0.5 text-[10px] text-[var(--at-ink-secondary)] ring-1 ring-[var(--at-border)]"
          >
            <span className="text-[var(--at-ink-muted)]">{chip.label}=</span>
            <span className="truncate font-mono text-[var(--at-ink)]">{chip.value}</span>
          </span>
        ))}
        {isActive && slot.promptId && (
          <button
            type="button"
            disabled={isCancelling}
            title="取消此项"
            onClick={() => onCancel(slot.promptId!)}
            className="ml-auto inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[10px] text-rose-600 hover:bg-rose-500/15 disabled:opacity-50 dark:text-rose-300"
          >
            <Square className="h-2.5 w-2.5 fill-current" />
            <span>{isCancelling ? '…' : '取消'}</span>
          </button>
        )}
      </div>

      {/* 主视觉区域 */}
      <div className="relative flex min-h-[150px] flex-1 items-center justify-center bg-neutral-100/75 dark:bg-black/35">
        {primaryArt && status && slot.promptId ? (
          <div className="group relative flex h-full w-full flex-col items-center justify-center">
            {mediaKind === 'video' ? (
              <video
                src={api.mediaUrl(primaryArt.path)}
                controls
                playsInline
                className="max-h-72 w-full object-contain"
              />
            ) : mediaKind === 'audio' ? (
              <div className="flex w-full flex-col items-center gap-2 p-3">
                <span className="truncate text-[11px] text-[var(--at-ink-secondary)]">
                  {primaryArt.path.split(/[\\/]/).pop()}
                </span>
                <audio src={api.mediaUrl(primaryArt.path)} controls className="w-full max-w-[220px]" />
              </div>
            ) : (
              <img
                src={api.mediaUrl(primaryArt.path)}
                alt={`#${slot.index + 1}`}
                onClick={() => onOpenLightbox(primaryArt, status)}
                className="max-h-72 w-full cursor-zoom-in object-contain transition duration-150 group-hover:scale-[1.01]"
              />
            )}

            {/* 左上角挑选复选框 */}
            {canSelect && (
              <button
                type="button"
                role="checkbox"
                aria-checked={selected}
                aria-label={`选择第 ${slot.index + 1} 项`}
                onClick={e => {
                  e.stopPropagation()
                  onToggleSelect()
                }}
                className={`absolute left-2 top-2 flex h-5 w-5 items-center justify-center rounded-md border shadow-sm transition ${
                  selected
                    ? 'border-[var(--at-accent)] bg-[var(--at-accent)] text-[var(--at-accent-fg)]'
                    : 'border-white/75 bg-black/45 text-white hover:bg-black/70'
                }`}
              >
                {selected && <Check className="h-3.5 w-3.5 stroke-[2.5]" />}
              </button>
            )}

            {/* 多产物 +N 角标 */}
            {artifacts.length > 1 && (
              <span className="pointer-events-none absolute right-2 top-2 rounded-full bg-black/65 px-1.5 py-0.5 font-mono text-[10px] text-white backdrop-blur">
                +{artifacts.length - 1}
              </span>
            )}

            {/* 图片悬停操作栏（不拦截未悬停点击）；视频/音频改为底部非重叠操作条 */}
            {isImage ? (
              <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/80 via-black/40 to-transparent px-2 pb-1.5 pt-5 opacity-0 transition group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100">
                <span className="font-mono text-[10px] text-zinc-200">
                  {primaryArt.width && primaryArt.height ? `${primaryArt.width}×${primaryArt.height}` : ''}
                </span>
                {renderActionButtons(true)}
              </div>
            ) : (
              <div className="flex w-full items-center justify-between border-t border-[var(--at-border)] bg-[var(--at-elevated)]/70 px-2 py-1">
                <span className="font-mono text-[10px] text-[var(--at-ink-muted)]">
                  {mediaKind === 'video' ? '视频' : '音频'}
                </span>
                {renderActionButtons(false)}
              </div>
            )}
          </div>
        ) : isActive && slot.promptId && status?.previewSeq !== undefined ? (
          <div className="relative flex h-full w-full items-center justify-center">
            <img
              src={api.previewUrl(slot.promptId, status.previewSeq)}
              alt={`#${slot.index + 1} 实时潜空间预览`}
              className="max-h-72 w-full object-contain opacity-95"
            />
            <span className="absolute left-2 top-2 rounded bg-black/65 px-1.5 py-0.5 font-mono text-[10px] text-white backdrop-blur">
              {pct !== undefined ? `采样 ${pct}%` : '实时预览'}
            </span>
          </div>
        ) : isActive ? (
          <div className="flex w-full flex-col items-center justify-center gap-2 px-3 py-6 text-center text-[11px] text-[var(--at-ink-muted)]">
            <Loader2 className="h-4 w-4 animate-spin text-[var(--at-accent)]" />
            <span>
              {state === 'queued'
                ? (status?.queuePosition ? `排队第 ${status.queuePosition}` : '排队中…')
                : (pct !== undefined ? `采样 ${pct}%` : '生成中…')}
            </span>
            <div className="h-1 w-24 overflow-hidden rounded-full bg-[var(--at-border)]">
              <div
                className="h-full bg-[var(--at-accent)] transition-all duration-300"
                style={{ width: `${pct ?? 12}%` }}
              />
            </div>
          </div>
        ) : state === 'unknown' && slot.promptId ? (
          <div className="flex flex-col items-center justify-center gap-2 px-3 py-5 text-center text-[11px] text-amber-700 dark:text-amber-200">
            <AlertCircle className="h-4 w-4" />
            <span>{pollError || status?.error?.message || '状态待确认'}</span>
            <button
              type="button"
              disabled={isRechecking}
              onClick={() => onRecheck(slot.promptId!)}
              className="rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium hover:bg-amber-500/25 disabled:opacity-50"
            >
              {isRechecking ? '核对中…' : '重新核对'}
            </button>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center gap-1.5 px-3 py-5 text-center text-[11px] text-rose-700 dark:text-rose-200">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span className="line-clamp-3 break-words">
              {isNotFound
                ? (pollError || '运行记录不存在')
                : state === 'cancelled'
                  ? '已取消'
                  : (slot.error || status?.error?.message || pollError || '执行失败')}
            </span>
          </div>
        )}
      </div>
    </div>
  )
}
