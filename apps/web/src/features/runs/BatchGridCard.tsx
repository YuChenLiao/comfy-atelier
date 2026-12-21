import { useMemo, useState } from 'react'
import {
  AlertCircle,
  ArrowLeftRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Columns2,
  Grid2x2,
  LayoutGrid,
  Loader2,
  MessageSquarePlus,
  Square,
  Star,
  X,
} from 'lucide-react'
import type { GenerationRunDto, RunArtifact, RunStatusDto } from '@atelier/shared'
import { BatchCompareModal } from './BatchCompareModal.js'
import { computeBatchStats, computeBatchVarDiffs, inferMediaKind } from './batch-grid.js'
import type { BatchArtifactTarget, BatchLightboxItem, ParsedBatchResult } from './batch-grid.js'
import { BatchGridCell } from './BatchGridCell.js'
import { extractRunSummary } from './run-params.js'
import { RunParamsPanel } from './RunParamsPanel.js'
import { useBatchRunStatuses } from './useBatchRunStatuses.js'

export interface BatchAddToChatOutcome {
  added: number
  skippedDuplicate?: number
  skippedLimit: number
  missingCount: number
}

interface BatchGridCardProps {
  batch: ParsedBatchResult
  runsByPromptId: ReadonlyMap<string, GenerationRunDto>
  liveStatusByPromptId?: ReadonlyMap<string, RunStatusDto>
  sseConnected?: boolean
  disabled?: boolean
  onOpenLightbox: (artifact: RunArtifact, run: RunStatusDto) => void
  onOpenBatchLightbox?: (items: BatchLightboxItem[], initialIndex: number) => void
  onRerun: (artifact: RunArtifact, promptId: string) => void
  onStarToggle: (promptId: string, starred: boolean) => Promise<boolean> | boolean | void
  onAddSingleToChat?: (promptId: string, artifact: RunArtifact) => void
  onAddBatchToChat?: (items: Array<{ promptId: string; artifact: RunArtifact }>) => Promise<BatchAddToChatOutcome>
}

function cellSelectionKey(promptId: string, artifactPath: string): string {
  return `${promptId}::${artifactPath}`
}

export function BatchGridCard({
  batch,
  runsByPromptId,
  liveStatusByPromptId,
  sseConnected,
  disabled,
  onOpenLightbox,
  onOpenBatchLightbox,
  onRerun,
  onStarToggle,
  onAddSingleToChat,
  onAddBatchToChat,
}: BatchGridCardProps) {
  const [viewMode, setViewMode] = useState<'matrix' | 'grid'>(() => (batch.matrix ? 'matrix' : 'grid'))
  const [transposed, setTransposed] = useState(false)
  const [gridCols, setGridCols] = useState<2 | 3 | 4>(() => (batch.slots.length <= 4 ? 2 : 3))
  const [paramsOpen, setParamsOpen] = useState(false)
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set())
  const [compareOpen, setCompareOpen] = useState(false)
  const [pickFeedback, setPickFeedback] = useState<string | null>(null)
  const [isAddingBatch, setIsAddingBatch] = useState(false)

  const {
    statusByPromptId,
    pollErrors,
    notFoundIds,
    cancellingIds,
    recheckingIds,
    isCancellingAll,
    pollStalled,
    retryPoll,
    cancelRun,
    cancelAllActive,
    recheckRun,
    toggleStar,
  } = useBatchRunStatuses({
    promptIds: batch.consumedPromptIds,
    runsByPromptId,
    liveStatusByPromptId,
    sseConnected,
    onStarToggle,
  })

  const { sharedVars, uniformWorkflowId, diffChipsByIndex } = useMemo(
    () => computeBatchVarDiffs(batch.slots, statusByPromptId, batch.gridKeys),
    [batch.slots, batch.gridKeys, statusByPromptId],
  )
  const sharedParamSummary = useMemo(() => extractRunSummary(sharedVars), [sharedVars])

  const stats = useMemo(
    () => computeBatchStats(batch.slots, statusByPromptId),
    [batch.slots, statusByPromptId],
  )

  // Flatten all completed artifacts across the batch for Lightbox prev/next navigation
  const allCompletedLightboxItems = useMemo<BatchLightboxItem[]>(() => {
    const items: BatchLightboxItem[] = []
    for (const slot of batch.slots) {
      if (!slot.promptId) continue
      const st = statusByPromptId.get(slot.promptId)
      if (!st || st.state !== 'done') continue
      const arts = st.artifacts && st.artifacts.length > 0 ? st.artifacts : (slot.initialArtifacts ?? [])
      for (const art of arts) {
        items.push({ promptId: slot.promptId, artifact: art, fallbackRun: st })
      }
    }
    return items
  }, [batch.slots, statusByPromptId])

  // Resolve selected targets in slot order
  const selectedTargets = useMemo<BatchArtifactTarget[]>(() => {
    const out: BatchArtifactTarget[] = []
    for (const slot of batch.slots) {
      if (!slot.promptId) continue
      const st = statusByPromptId.get(slot.promptId)
      const art = st?.artifacts?.[0] ?? slot.initialArtifacts?.[0]
      if (!st || !art || st.state !== 'done') continue
      if (selectedKeys.has(cellSelectionKey(slot.promptId, art.path))) {
        out.push({ promptId: slot.promptId, artifact: art, run: st, slotIndex: slot.index })
      }
    }
    return out
  }, [batch.slots, statusByPromptId, selectedKeys])

  const canCompareSelected = selectedTargets.length === 2
    && inferMediaKind(selectedTargets[0]!.artifact) === 'image'
    && inferMediaKind(selectedTargets[1]!.artifact) === 'image'

  const handleOpenCellLightbox = (artifact: RunArtifact, run: RunStatusDto): void => {
    if (onOpenBatchLightbox && allCompletedLightboxItems.length > 1) {
      const idx = allCompletedLightboxItems.findIndex(
        item => item.promptId === run.promptId && item.artifact.path === artifact.path,
      )
      if (idx >= 0) {
        onOpenBatchLightbox(allCompletedLightboxItems, idx)
        return
      }
    }
    onOpenLightbox(artifact, run)
  }

  const handleToggleSelect = (promptId: string, artifactPath: string): void => {
    const key = cellSelectionKey(promptId, artifactPath)
    setPickFeedback(null)
    setSelectedKeys(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const handleAddTargetsToChat = async (targets: BatchArtifactTarget[]): Promise<void> => {
    if (!onAddBatchToChat || targets.length === 0 || isAddingBatch) return
    setIsAddingBatch(true)
    setPickFeedback(null)
    try {
      const res = await onAddBatchToChat(targets.map(t => ({ promptId: t.promptId, artifact: t.artifact })))
      const parts: string[] = []
      if (res.added > 0) parts.push(`已加入 ${res.added} 张引用`)
      if (res.skippedDuplicate && res.skippedDuplicate > 0) parts.push(`已存在 ${res.skippedDuplicate} 张引用`)
      if (res.skippedLimit > 0) parts.push(`${res.skippedLimit} 张超出单次 8 图上限`)
      if (res.missingCount > 0) parts.push(`${res.missingCount} 张尚未入库`)
      setPickFeedback(parts.join(' · ') || '暂无可加入的资产')
      if (res.added > 0 && res.skippedLimit === 0) setSelectedKeys(new Set())
    } finally {
      setIsAddingBatch(false)
    }
  }

  const handleBulkStar = async (): Promise<void> => {
    const unstarredIds = [
      ...new Set(selectedTargets.filter(t => !t.run.starred).map(t => t.promptId)),
    ]
    if (unstarredIds.length === 0) {
      setPickFeedback('选中项均已收藏')
      return
    }
    const results = await Promise.all(unstarredIds.map(pid => toggleStar(pid)))
    const okCount = results.filter(Boolean).length
    setPickFeedback(
      okCount === unstarredIds.length
        ? `已收藏 ${okCount} 项`
        : okCount > 0
          ? `已收藏 ${okCount}/${unstarredIds.length} 项（部分失败）`
          : '收藏失败，请稍后重试',
    )
  }

  const activeMatrix = viewMode === 'matrix' && batch.matrix ? batch.matrix : null
  const matrixHiddenKeys = useMemo(
    () => (activeMatrix ? new Set([activeMatrix.rowKey, activeMatrix.colKey]) : undefined),
    [activeMatrix],
  )
  const rowAxis = activeMatrix
    ? (transposed ? { key: activeMatrix.colKey, values: activeMatrix.colValues } : { key: activeMatrix.rowKey, values: activeMatrix.rowValues })
    : null
  const colAxis = activeMatrix
    ? (transposed ? { key: activeMatrix.rowKey, values: activeMatrix.rowValues } : { key: activeMatrix.colKey, values: activeMatrix.colValues })
    : null

  const renderSlotCell = (slot: ParsedBatchResult['slots'][number], hiddenKeys?: ReadonlySet<string>) => {
    const st = slot.promptId ? statusByPromptId.get(slot.promptId) : undefined
    const primaryArt = st?.artifacts?.[0] ?? slot.initialArtifacts?.[0]
    const selKey = slot.promptId && primaryArt ? cellSelectionKey(slot.promptId, primaryArt.path) : ''
    return (
      <BatchGridCell
        key={`${slot.index}-${slot.promptId ?? 'err'}`}
        slot={slot}
        status={st}
        diffChips={diffChipsByIndex.get(slot.index) ?? []}
        hiddenChipKeys={hiddenKeys}
        selected={Boolean(selKey && selectedKeys.has(selKey))}
        pollError={slot.promptId ? pollErrors.get(slot.promptId) : undefined}
        isNotFound={Boolean(slot.promptId && notFoundIds.has(slot.promptId))}
        isCancelling={Boolean(slot.promptId && cancellingIds.has(slot.promptId))}
        isRechecking={Boolean(slot.promptId && recheckingIds.has(slot.promptId))}
        disabled={disabled}
        onToggleSelect={() => {
          if (slot.promptId && primaryArt) handleToggleSelect(slot.promptId, primaryArt.path)
        }}
        onOpenLightbox={handleOpenCellLightbox}
        onToggleStar={toggleStar}
        onRerun={onRerun}
        onAddSingleToChat={onAddSingleToChat}
        onCancel={pid => void cancelRun(pid)}
        onRecheck={pid => void recheckRun(pid)}
      />
    )
  }

  const flatColsClass = gridCols === 4
    ? 'grid-cols-2 sm:grid-cols-4'
    : gridCols === 3
      ? 'grid-cols-2 sm:grid-cols-3'
      : 'grid-cols-2'

  return (
    <div className="my-2 overflow-clip rounded-xl border border-[var(--at-border-strong)] bg-[var(--at-surface)] shadow-sm">
      {/* 顶部汇总栏 */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--at-border)] bg-[var(--at-elevated)]/65 px-3 py-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-2 text-[var(--at-ink)]">
          {stats.active > 0 ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--at-accent)]" />
          ) : stats.done > 0 ? (
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 dark:text-emerald-400" />
          ) : (
            <AlertCircle className="h-3.5 w-3.5 text-rose-500 dark:text-rose-400" />
          )}
          <span className="font-semibold">
            {activeMatrix
              ? `X/Y 矩阵 · ${rowAxis!.key} × ${colAxis!.key}`
              : `批量对比 · ${uniformWorkflowId ?? '多工作流'}`}
          </span>
          <span className="text-[var(--at-ink-muted)]">
            已完成 {stats.done}/{stats.total}
            {stats.active > 0 ? ` · ${stats.active} 进行中` : ''}
            {stats.failed > 0 ? ` · ${stats.failed} 失败` : ''}
          </span>
          {batch.aborted && (
            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
              已中止（{batch.submitted}/{batch.totalExpected}）
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {batch.matrix && (
            <>
              <div className="inline-flex rounded-md border border-[var(--at-border-strong)] bg-[var(--at-surface)] p-0.5 text-[10px]">
                <button
                  type="button"
                  onClick={() => setViewMode('matrix')}
                  className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition ${
                    viewMode === 'matrix'
                      ? 'bg-[var(--at-accent-soft)] font-medium text-[var(--at-accent)]'
                      : 'text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]'
                  }`}
                >
                  <Grid2x2 className="h-3 w-3" />
                  矩阵
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('grid')}
                  className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 transition ${
                    viewMode === 'grid'
                      ? 'bg-[var(--at-accent-soft)] font-medium text-[var(--at-accent)]'
                      : 'text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]'
                  }`}
                >
                  <LayoutGrid className="h-3 w-3" />
                  网格
                </button>
              </div>
              {viewMode === 'matrix' && (
                <button
                  type="button"
                  onClick={() => setTransposed(v => !v)}
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-1.5 py-0.5 text-[10px] text-[var(--at-ink-secondary)] hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)]"
                >
                  <ArrowLeftRight className="h-3 w-3" />
                  转置
                </button>
              )}
            </>
          )}

          {viewMode === 'grid' && (
            <div className="inline-flex rounded-md border border-[var(--at-border-strong)] bg-[var(--at-surface)] p-0.5 text-[10px]">
              {([2, 3, 4] as const).map(cols => (
                <button
                  key={cols}
                  type="button"
                  onClick={() => setGridCols(cols)}
                  className={`rounded px-1.5 py-0.5 transition ${
                    gridCols === cols
                      ? 'bg-[var(--at-accent-soft)] font-medium text-[var(--at-accent)]'
                      : 'text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]'
                  }`}
                >
                  {cols}列
                </button>
              ))}
            </div>
          )}

          {sharedParamSummary.hasAny && (
            <button
              type="button"
              aria-expanded={paramsOpen}
              onClick={() => setParamsOpen(v => !v)}
              className="inline-flex items-center gap-0.5 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--at-ink-secondary)] hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)]"
            >
              <span>共用参数</span>
              {paramsOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            </button>
          )}

          {stats.active > 0 && (
            <button
              type="button"
              disabled={isCancellingAll}
              onClick={() => void cancelAllActive()}
              className="inline-flex items-center gap-1 rounded-md border border-rose-500/35 bg-rose-500/10 px-2 py-0.5 text-[10px] font-medium text-rose-600 transition hover:bg-rose-500/20 disabled:opacity-50 dark:text-rose-200"
            >
              <Square className="h-2.5 w-2.5 fill-current" />
              {isCancellingAll ? '取消中…' : '全部取消'}
            </button>
          )}
        </div>
      </div>

      {/* 聚合进度条 */}
      {stats.active > 0 && (
        <div className="h-1 w-full bg-[var(--at-elevated)]">
          <div className="h-full bg-[var(--at-accent)] transition-all duration-300" style={{ width: `${Math.max(8, stats.avgPct)}%` }} />
        </div>
      )}

      {/* 断线轮询耗尽提示 */}
      {pollStalled && stats.active > 0 && (
        <div className="flex items-center justify-between gap-2 border-b border-amber-500/25 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-800 dark:text-amber-200">
          <span>状态刷新连续失败，点击手动重试</span>
          <button type="button" onClick={retryPoll} className="rounded border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium hover:bg-amber-500/25">
            重试刷新
          </button>
        </div>
      )}

      {/* 可展开共用参数 */}
      {paramsOpen && sharedParamSummary.hasAny && <RunParamsPanel summary={sharedParamSummary} />}

      {/* 网格主体 */}
      <div className="p-2.5">
        {activeMatrix && rowAxis && colAxis ? (
          <div className="overflow-x-auto pb-1">
            <div
              className="grid gap-2"
              style={{
                gridTemplateColumns: `minmax(84px, auto) repeat(${colAxis.values.length}, minmax(148px, 1fr))`,
              }}
            >
              {/* 左上角轴标题 */}
              <div className="sticky left-0 z-[2] flex items-center justify-center rounded-md border border-[var(--at-border)] bg-[var(--at-elevated)] px-2 py-1.5 text-center font-mono text-[10px] text-[var(--at-ink-muted)]">
                {rowAxis.key} \ {colAxis.key}
              </div>

              {/* 列坐标表头 */}
              {colAxis.values.map((colVal, cIdx) => (
                <div
                  key={`col-${cIdx}`}
                  title={`${colAxis.key}=${colVal}`}
                  className="truncate rounded-md border border-[var(--at-border)] bg-[var(--at-elevated)] px-2 py-1.5 text-center font-mono text-[10px] font-semibold text-[var(--at-ink)]"
                >
                  {colAxis.key}={colVal}
                </div>
              ))}

              {/* 行坐标 + 数据格 */}
              {rowAxis.values.map((rowVal, rIdx) => (
                <div key={`row-frag-${rIdx}`} className="contents">
                  <div
                    title={`${rowAxis.key}=${rowVal}`}
                    className="sticky left-0 z-[2] flex items-center justify-center rounded-md border border-[var(--at-border)] bg-[var(--at-elevated)] px-2 py-2 text-center font-mono text-[10px] font-semibold text-[var(--at-ink)]"
                  >
                    <span className="line-clamp-3 break-all">{rowVal}</span>
                  </div>
                  {colAxis.values.map((_, cIdx) => {
                    const origR = transposed ? cIdx : rIdx
                    const origC = transposed ? rIdx : cIdx
                    const slotIdx = activeMatrix.gridIndexAt(origR, origC)
                    const slot = batch.slots[slotIdx]
                    if (!slot) return <div key={`empty-${rIdx}-${cIdx}`} />
                    return renderSlotCell(slot, matrixHiddenKeys)
                  })}
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className={`grid gap-2 ${flatColsClass}`}>
            {batch.slots.map(slot => renderSlotCell(slot))}
          </div>
        )}
      </div>

      {/* 底部粘性挑选操作条 */}
      {(selectedTargets.length > 0 || pickFeedback) && (
        <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--at-border-strong)] bg-[var(--at-elevated)]/95 px-3 py-2 text-xs backdrop-blur">
          <div className="flex flex-wrap items-center gap-2">
            {selectedTargets.length > 0 && <span className="font-semibold text-[var(--at-ink)]">已选 {selectedTargets.length} 张</span>}
            {selectedTargets.length > 8 && <span className="text-[11px] text-amber-600 dark:text-amber-300">单次最多引用 8 张</span>}
            {pickFeedback && <span className="text-[11px] text-[var(--at-accent)]">{pickFeedback}</span>}
          </div>

          {selectedTargets.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {canCompareSelected && (
                <button type="button" onClick={() => setCompareOpen(true)} className="inline-flex items-center gap-1 rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--at-ink)] hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)]">
                  <Columns2 className="h-3.5 w-3.5" />双图对比
                </button>
              )}
              <button type="button" onClick={() => void handleBulkStar()} className="inline-flex items-center gap-1 rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--at-ink)] hover:bg-[var(--at-hover)]">
                <Star className="h-3.5 w-3.5" />批量收藏
              </button>
              {onAddBatchToChat && (
                <button type="button" disabled={isAddingBatch} onClick={() => void handleAddTargetsToChat(selectedTargets)} className="inline-flex items-center gap-1 rounded-lg bg-[var(--at-accent)] px-3 py-1 text-[11px] font-semibold text-[var(--at-accent-fg)] hover:bg-[var(--at-accent-hover)] disabled:opacity-50">
                  <MessageSquarePlus className="h-3.5 w-3.5" />{isAddingBatch ? '加入中…' : '加入对话 (@引用)'}
                </button>
              )}
              <button type="button" aria-label="清空选择" onClick={() => { setSelectedKeys(new Set()); setPickFeedback(null) }} className="rounded-lg p-1 text-[var(--at-ink-muted)] hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)]">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      )}

      {compareOpen && canCompareSelected && (
        <BatchCompareModal
          left={selectedTargets[0]!}
          right={selectedTargets[1]!}
          onClose={() => setCompareOpen(false)}
          onPickItems={targets => void handleAddTargetsToChat(targets)}
        />
      )}
    </div>
  )
}
