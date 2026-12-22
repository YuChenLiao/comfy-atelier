import { useMemo, useState } from 'react'
import { Columns2, LayoutGrid, MessageSquarePlus } from 'lucide-react'
import { api } from '../../api/client.js'
import { Modal, ModalHeader } from '../../components/index.js'
import type { BatchArtifactTarget } from './batch-grid.js'
import { formatAxisValue } from './batch-grid.js'
import { ImageCompareViewer } from './ImageCompareViewer.js'
import { RUN_PARAM_LABELS } from './run-params.js'

interface BatchCompareModalProps {
  left: BatchArtifactTarget
  right: BatchArtifactTarget
  onClose: () => void
  onPickItems: (targets: BatchArtifactTarget[]) => void
}

interface DiffRow {
  key: string
  label: string
  leftVal: string
  rightVal: string
}

const COMPARE_LABELS: Record<string, string> = {
  ...RUN_PARAM_LABELS,
  prompt: '正向提示词',
  positive: '正向提示词',
  negative: '负向提示词',
  negative_prompt: '负向提示词',
}

function buildCompareDiffRows(left: BatchArtifactTarget, right: BatchArtifactTarget): DiffRow[] {
  const rows: DiffRow[] = []

  const wfL = left.run.workflowId || '—'
  const wfR = right.run.workflowId || '—'
  if (wfL !== wfR) {
    rows.push({ key: '__workflow__', label: '工作流', leftVal: wfL, rightVal: wfR })
  }

  const resL = left.artifact.width && left.artifact.height ? `${left.artifact.width}×${left.artifact.height}` : '—'
  const resR = right.artifact.width && right.artifact.height ? `${right.artifact.width}×${right.artifact.height}` : '—'
  if (resL !== resR) {
    rows.push({ key: '__resolution__', label: '分辨率', leftVal: resL, rightVal: resR })
  }

  const varsL = left.run.vars ?? {}
  const varsR = right.run.vars ?? {}
  const allKeys = [...new Set([...Object.keys(varsL), ...Object.keys(varsR)])].sort((a, b) => a.localeCompare(b))
  for (const key of allKeys) {
    const valL = formatAxisValue(varsL[key])
    const valR = formatAxisValue(varsR[key])
    if (valL === valR) continue
    rows.push({
      key,
      label: COMPARE_LABELS[key] ?? key,
      leftVal: valL,
      rightVal: valR,
    })
  }

  return rows
}

export function BatchCompareModal({
  left,
  right,
  onClose,
  onPickItems,
}: BatchCompareModalProps) {
  const [viewMode, setViewMode] = useState<'side' | 'split'>('side')
  const [failedPaths, setFailedPaths] = useState<Set<string>>(() => new Set())
  const diffRows = useMemo(() => buildCompareDiffRows(left, right), [left, right])

  return (
    <Modal
      ariaLabel="双图并排对比"
      onClose={onClose}
      closeOnBackdrop={viewMode === 'side'}
      size="6xl"
      backdropTone="dark"
      panelClassName="max-h-[92vh]"
    >
      <ModalHeader
        title="双图对比"
        closeLabel="关闭对比"
        onClose={onClose}
        className="bg-[var(--at-elevated)]/70 py-2.5"
        badge={(
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-[11px] font-normal text-[var(--at-ink-muted)]">
              #{left.slotIndex + 1} vs #{right.slotIndex + 1}
            </span>
            <div className="inline-flex rounded-lg border border-[var(--at-border)] bg-[var(--at-surface)] p-0.5 text-[11px]">
              <button
                type="button"
                aria-pressed={viewMode === 'side'}
                onClick={() => setViewMode('side')}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition ${
                  viewMode === 'side'
                    ? 'bg-[var(--at-accent-soft)] text-[var(--at-accent)]'
                    : 'text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]'
                }`}
              >
                <LayoutGrid className="h-3 w-3" />
                并排对比
              </button>
              <button
                type="button"
                aria-pressed={viewMode === 'split'}
                onClick={() => setViewMode('split')}
                className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium transition ${
                  viewMode === 'split'
                    ? 'bg-[var(--at-accent-soft)] text-[var(--at-accent)]'
                    : 'text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]'
                }`}
              >
                <Columns2 className="h-3 w-3" />
                A/B 卷帘
              </button>
            </div>
          </div>
        )}
      />

        {/* 图片对比区 */}
        {viewMode === 'split' ? (
          <div className="flex-1 overflow-hidden bg-neutral-100/75 p-4 dark:bg-[#090a0d]">
            <ImageCompareViewer
              beforeUrl={api.mediaUrl(left.artifact.path)}
              afterUrl={api.mediaUrl(right.artifact.path)}
              beforeLabel={`A · 左图 #${left.slotIndex + 1}`}
              afterLabel={`B · 右图 #${right.slotIndex + 1}`}
              resetKey={`${left.artifact.path}::${right.artifact.path}`}
              maxHeightClass="h-[46vh] w-full md:h-[54vh]"
            />
          </div>
        ) : (
        <div className="grid flex-1 grid-cols-1 gap-3 overflow-y-auto bg-neutral-100/75 p-4 dark:bg-[#090a0d] md:grid-cols-2">
          {[
            { label: `左图 #${left.slotIndex + 1}`, target: left },
            { label: `右图 #${right.slotIndex + 1}`, target: right },
          ].map(({ label, target }) => (
            <div
              key={`${target.promptId}-${target.artifact.path}`}
              className="flex flex-col overflow-hidden rounded-xl border border-[var(--at-border)] bg-[var(--at-surface)]"
            >
              <div className="flex items-center justify-between border-b border-[var(--at-border)] bg-[var(--at-elevated)]/60 px-3 py-1.5 text-[11px]">
                <span className="font-semibold text-[var(--at-ink)]">{label}</span>
                <span className="font-mono text-[10px] text-[var(--at-ink-muted)]">
                  {target.promptId.slice(0, 8)}
                </span>
              </div>
              <div className="flex flex-1 items-center justify-center bg-neutral-100/60 p-2 dark:bg-black/40">
                {failedPaths.has(target.artifact.path) ? (
                  <div role="alert" className="rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-2 text-xs text-rose-700 dark:text-rose-200">
                    图片加载失败
                  </div>
                ) : (
                  <img
                    src={api.mediaUrl(target.artifact.path)}
                    alt={label}
                    onError={() => setFailedPaths(prev => new Set(prev).add(target.artifact.path))}
                    className="max-h-[54vh] w-full rounded object-contain"
                  />
                )}
              </div>
            </div>
          ))}
        </div>
        )}

        {/* 参数差异对照表 */}
        <div className="max-h-44 overflow-y-auto border-t border-[var(--at-border)] bg-[var(--at-elevated)]/40 px-4 py-2.5 text-xs">
          {diffRows.length === 0 ? (
            <div className="text-center text-[11px] text-[var(--at-ink-muted)]">
              两张图使用完全相同的参数（仅随机采样差异或同一批次参数）
            </div>
          ) : (
            <table className="w-full border-collapse text-[11px]">
              <thead>
                <tr className="border-b border-[var(--at-border)] text-left text-[10px] text-[var(--at-ink-muted)]">
                  <th className="w-28 py-1 pr-2 font-medium">差异参数</th>
                  <th className="py-1 pr-2 font-medium">左图 #{left.slotIndex + 1}</th>
                  <th className="py-1 font-medium">右图 #{right.slotIndex + 1}</th>
                </tr>
              </thead>
              <tbody>
                {diffRows.map(row => (
                  <tr key={row.key} className="border-b border-[var(--at-border)]/50 last:border-b-0">
                    <td className="py-1 pr-2 font-medium text-[var(--at-ink-secondary)]">{row.label}</td>
                    <td className="break-all py-1 pr-2 font-mono text-[var(--at-ink)]">{row.leftVal}</td>
                    <td className="break-all py-1 font-mono text-[var(--at-ink)]">{row.rightVal}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {/* 底部操作条 */}
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--at-border)] bg-[var(--at-surface)] px-4 py-2.5 text-xs">
          <button
            type="button"
            onClick={() => {
              onPickItems([left])
              onClose()
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-3 py-1.5 font-medium text-[var(--at-ink)] hover:bg-[var(--at-hover)]"
          >
            <MessageSquarePlus className="h-3.5 w-3.5 text-[var(--at-accent)]" />
            选用左图 (@引用)
          </button>
          <button
            type="button"
            onClick={() => {
              onPickItems([right])
              onClose()
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-3 py-1.5 font-medium text-[var(--at-ink)] hover:bg-[var(--at-hover)]"
          >
            <MessageSquarePlus className="h-3.5 w-3.5 text-[var(--at-accent)]" />
            选用右图 (@引用)
          </button>
          <button
            type="button"
            onClick={() => {
              onPickItems([left, right])
              onClose()
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--at-accent)] px-3.5 py-1.5 font-semibold text-[var(--at-accent-fg)] hover:bg-[var(--at-accent-hover)]"
          >
            <MessageSquarePlus className="h-3.5 w-3.5" />
            两张都加入对话 (@引用)
          </button>
        </div>
    </Modal>
  )
}
