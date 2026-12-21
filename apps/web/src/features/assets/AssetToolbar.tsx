import { CheckSquare, Maximize2, Minimize2, RefreshCw, Search, Star, Trash2 } from 'lucide-react'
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
  expanded: boolean
  loading: boolean
  onChangeQ: (q: string) => void
  onChangeWorkflow: (wf: string) => void
  onChangeCheckpoint: (ckpt: string) => void
  onChangeAspect: (aspect: AssetAspectFilter) => void
  onToggleFavoriteOnly: () => void
  onToggleSelecting: () => void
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
  expanded,
  loading,
  onChangeQ,
  onChangeWorkflow,
  onChangeCheckpoint,
  onChangeAspect,
  onToggleFavoriteOnly,
  onToggleSelecting,
  onBatchTrash,
  onRefresh,
  onOpenTrash,
  onToggleExpand,
}: AssetToolbarProps) {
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
              title={selecting ? '退出多选' : '多选批量操作'}
              onClick={onToggleSelecting}
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition ${
                selecting
                  ? 'border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] text-[var(--at-accent)]'
                  : 'border-[var(--at-border)] bg-[var(--at-surface)] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]'
              }`}
            >
              <CheckSquare className="h-3 w-3" />
              {selecting ? `已选 ${selectedCount}` : '选择'}
            </button>

            {selecting && selectedCount > 0 && (
              <button
                type="button"
                onClick={onBatchTrash}
                className="inline-flex items-center gap-1 rounded-md border border-rose-500/35 bg-rose-500/10 px-2 py-1 text-[11px] font-medium text-rose-600 transition hover:bg-rose-500/20 dark:text-rose-200"
              >
                <Trash2 className="h-3 w-3" />
                移入回收站
              </button>
            )}

            <button
              type="button"
              title="刷新资产库"
              onClick={onRefresh}
              className="rounded-md border border-[var(--at-border)] bg-[var(--at-surface)] p-1 text-[var(--at-ink-secondary)] transition hover:text-[var(--at-ink)]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>

            <button
              type="button"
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
