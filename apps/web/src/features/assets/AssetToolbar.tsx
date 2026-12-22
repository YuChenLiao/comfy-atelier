import { CheckSquare, Download, Loader2, Maximize2, Minimize2, RefreshCw, Search, Star, Trash2 } from 'lucide-react'
import type { AssetAspectFilter } from '@atelier/shared'
import { PanelHeader } from '../../components/index.js'

interface AssetToolbarProps {
  q: string
  workflow: string
  checkpoint: string
  aspect: AssetAspectFilter
  favoriteOnly: boolean
  workflows: string[]
  total: number
  loadedCount: number
  trashCount: number
  selecting: boolean
  selectedCount: number
  allSelected: boolean
  allSelectedFavorited: boolean
  stripMetadata: boolean
  batchBusy: boolean
  exportingZip: boolean
  expanded: boolean
  loading: boolean
  onChangeQ: (q: string) => void
  onChangeWorkflow: (wf: string) => void
  onChangeCheckpoint: (ckpt: string) => void
  onChangeAspect: (aspect: AssetAspectFilter) => void
  onToggleFavoriteOnly: () => void
  onToggleSelecting: () => void
  onToggleSelectAll: () => void
  onBatchFavorite: (favorite: boolean) => void
  onBatchExportZip: () => void
  onToggleStripMetadata: () => void
  onBatchTrash: () => void
  onRefresh: () => void
  onOpenTrash: () => void
  onToggleExpand?: () => void
}

const ASPECTS: Array<{ id: AssetAspectFilter; label: string }> = [
  { id: '', label: '全部' },
  { id: 'landscape', label: '横' },
  { id: 'portrait', label: '竖' },
  { id: 'square', label: '方' },
]

export function AssetToolbar({
  q,
  workflow,
  checkpoint,
  aspect,
  favoriteOnly,
  workflows,
  total,
  loadedCount,
  trashCount,
  selecting,
  selectedCount,
  allSelected,
  allSelectedFavorited,
  stripMetadata,
  batchBusy,
  exportingZip,
  expanded,
  loading,
  onChangeQ,
  onChangeWorkflow,
  onChangeCheckpoint,
  onChangeAspect,
  onToggleFavoriteOnly,
  onToggleSelecting,
  onToggleSelectAll,
  onBatchFavorite,
  onBatchExportZip,
  onToggleStripMetadata,
  onBatchTrash,
  onRefresh,
  onOpenTrash,
  onToggleExpand,
}: AssetToolbarProps) {
  const busy = batchBusy || exportingZip
  const actionsDisabled = selectedCount === 0 || busy

  return (
    <div className="space-y-2 border-b border-[var(--at-border)] px-3 py-2.5 text-xs">
      <PanelHeader
        borderless
        title="资产库"
        badge={<span className="font-mono text-[11px] font-normal text-[var(--at-ink-muted)]">{loadedCount} / {total}</span>}
        actions={(
          <>
            <button
              type="button"
              aria-pressed={selecting}
              disabled={busy}
              title={selecting ? '退出多选' : '多选批量操作'}
              onClick={onToggleSelecting}
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition disabled:opacity-40 ${
                selecting
                  ? 'border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] text-[var(--at-accent)]'
                  : 'border-[var(--at-border)] bg-[var(--at-surface)] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]'
              }`}
            >
              <CheckSquare className="h-3 w-3" />
              {selecting ? '完成' : '选择'}
            </button>

            <button
              type="button"
              aria-label="刷新资产库"
              title="刷新资产库"
              onClick={onRefresh}
              className="rounded-md border border-[var(--at-border)] bg-[var(--at-surface)] p-1 text-[var(--at-ink-secondary)] transition hover:text-[var(--at-ink)]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>

            <button
              type="button"
              aria-label={trashCount > 0 ? `回收站 (${trashCount})` : '回收站'}
              title="回收站"
              onClick={onOpenTrash}
              className="relative rounded-md border border-[var(--at-border)] bg-[var(--at-surface)] p-1 text-[var(--at-ink-secondary)] transition hover:text-[var(--at-ink)]"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {trashCount > 0 && (
                <span className="absolute -right-1 -top-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-rose-500 px-0.5 text-[9px] font-bold text-white">
                  {trashCount}
                </span>
              )}
            </button>

            {onToggleExpand && (
              <button
                type="button"
                aria-label={expanded ? '收起回侧边栏' : '展开宽屏瀑布流'}
                title={expanded ? '收起回侧边栏' : '展开宽屏瀑布流'}
                onClick={onToggleExpand}
                className="rounded-md border border-[var(--at-border)] bg-[var(--at-surface)] p-1 text-[var(--at-ink-secondary)] transition hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)]"
              >
                {expanded ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
              </button>
            )}
          </>
        )}
      />

      {/* 多选批量操作条 */}
      {selecting && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-[var(--at-accent-border)]/70 bg-[var(--at-accent-soft)]/50 px-2 py-1.5">
          <span className="font-mono text-[11px] font-medium text-[var(--at-accent)]">
            已选 {selectedCount}
          </span>
          <button
            type="button"
            disabled={loadedCount === 0 || busy}
            onClick={onToggleSelectAll}
            className="rounded-md border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2 py-1 text-[11px] font-medium text-[var(--at-ink)] transition hover:border-[var(--at-accent)] hover:text-[var(--at-accent)] disabled:opacity-40"
          >
            {allSelected && loadedCount > 0 ? '取消全选' : '全选当前'}
          </button>

          <button
            type="button"
            disabled={actionsDisabled}
            onClick={() => onBatchFavorite(!allSelectedFavorited)}
            className="inline-flex items-center gap-1 rounded-md border border-amber-500/35 bg-amber-500/10 px-2 py-1 text-[11px] font-medium text-amber-700 transition hover:bg-amber-500/20 disabled:opacity-40 dark:text-amber-300"
          >
            <Star className={`h-3 w-3 ${allSelectedFavorited ? 'fill-current' : ''}`} />
            {allSelectedFavorited ? '取消收藏' : '批量收藏'}
          </button>

          <button
            type="button"
            disabled={actionsDisabled}
            onClick={onBatchExportZip}
            className="inline-flex items-center gap-1 rounded-md border border-[var(--at-accent-border)] bg-[var(--at-surface)] px-2 py-1 text-[11px] font-medium text-[var(--at-accent)] transition hover:bg-[var(--at-accent-soft)] disabled:opacity-40"
          >
            {exportingZip ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}
            {exportingZip ? '打包中…' : '打包下载'}
          </button>

          <label
            className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1 py-0.5 text-[11px] text-[var(--at-ink-secondary)] select-none"
            title="导出 PNG/图片时自动剥离 ComfyUI 提示词与工作流元数据，适合对外分享"
          >
            <input
              type="checkbox"
              disabled={busy}
              checked={stripMetadata}
              onChange={onToggleStripMetadata}
              className="h-3 w-3 accent-[var(--at-accent)]"
            />
            去元数据
          </label>

          <button
            type="button"
            disabled={actionsDisabled}
            onClick={onBatchTrash}
            className="ml-auto inline-flex items-center gap-1 rounded-md border border-rose-500/35 bg-rose-500/10 px-2 py-1 text-[11px] font-medium text-rose-600 transition hover:bg-rose-500/20 disabled:opacity-40 dark:text-rose-200"
          >
            <Trash2 className="h-3 w-3" />
            移入回收站
          </button>
        </div>
      )}

      {/* 搜索框 */}
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--at-ink-muted)]" />
        <input
          value={q}
          onChange={e => onChangeQ(e.target.value)}
          placeholder="搜索提示词 / 文件名 / 工作流…"
          className="w-full rounded-lg border border-[var(--at-border)] bg-[var(--at-surface)] py-1.5 pl-7 pr-2.5 text-xs text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
        />
      </div>

      {/* 紧凑筛选条：仅收藏 + 方向 + 工作流 + 底模 */}
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={onToggleFavoriteOnly}
          className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition ${
            favoriteOnly
              ? 'border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300'
              : 'border-[var(--at-border)] bg-[var(--at-surface)] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]'
          }`}
        >
          <Star className={`h-3 w-3 ${favoriteOnly ? 'fill-current' : ''}`} />
          收藏
        </button>

        <div className="inline-flex overflow-hidden rounded-md border border-[var(--at-border)] bg-[var(--at-surface)]">
          {ASPECTS.map(item => (
            <button
              key={item.id || 'all'}
              type="button"
              onClick={() => onChangeAspect(item.id)}
              className={`px-2 py-1 text-[11px] transition ${
                aspect === item.id
                  ? 'bg-[var(--at-accent-soft)] font-medium text-[var(--at-accent)]'
                  : 'text-[var(--at-ink-secondary)] hover:bg-[var(--at-hover)]'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        {workflows.length > 0 && (
          <select
            aria-label="筛选工作流"
            value={workflow}
            onChange={e => onChangeWorkflow(e.target.value)}
            className="max-w-[130px] rounded-md border border-[var(--at-border)] bg-[var(--at-surface)] px-2 py-1 text-[11px] text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
          >
            <option value="">全部工作流</option>
            {workflows.map(wf => (
              <option key={wf} value={wf}>{wf}</option>
            ))}
          </select>
        )}

        <input
          value={checkpoint}
          onChange={e => onChangeCheckpoint(e.target.value)}
          placeholder="底模"
          className="w-24 rounded-md border border-[var(--at-border)] bg-[var(--at-surface)] px-2 py-1 text-[11px] text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
        />
      </div>
    </div>
  )
}
