import { CornerUpLeft, ListOrdered, Send, Trash2 } from 'lucide-react'
import type { QueuedMessageDraft, QueuePauseReason } from './useQueuedFollowup.js'

interface QueuedFollowupTrayProps {
  items: QueuedMessageDraft[]
  maxQueueSize: number
  isStreaming: boolean
  isPaused: boolean
  pauseReason?: QueuePauseReason | null
  hasPendingInteraction?: boolean
  disabled?: boolean
  onSendNow?: (id: string) => void
  onPopForEdit?: (id: string) => void
  onRemove?: (id: string) => void
}

function summarizeDraft(item: QueuedMessageDraft): string {
  const parts: string[] = []
  const trimmed = item.text.trim()
  if (trimmed) parts.push(trimmed)
  if (item.attachments.length > 0) parts.push(`${item.attachments.length} 个附件`)
  if ((item.assetIds?.length ?? 0) > 0) parts.push(`${item.assetIds!.length} 个资产`)
  if ((item.materialPayloads?.length ?? 0) > 0) parts.push(`${item.materialPayloads!.length} 个素材`)
  if ((item.regionPayloads?.length ?? 0) > 0) parts.push(`${item.regionPayloads!.length} 处局部重绘`)
  return parts.join(' · ') || '空指令'
}

export function QueuedFollowupTray({
  items,
  maxQueueSize,
  isStreaming,
  isPaused,
  pauseReason,
  hasPendingInteraction,
  disabled,
  onSendNow,
  onPopForEdit,
  onRemove,
}: QueuedFollowupTrayProps) {
  if (items.length === 0) return null

  const statusText = isPaused
    ? (pauseReason === 'dispatch_failed'
        ? '发送受阻已暂停，可重试或撤回编辑'
        : '已暂停自动发送（手动停止）')
    : isStreaming
      ? '当前回合结束后自动发送'
      : hasPendingInteraction
        ? '等待交互确认后自动发送'
        : '准备发送中…'

  return (
    <div
      role="region"
      aria-label="待发送队列"
      className="mx-auto mb-2 max-w-3xl rounded-xl border border-[var(--at-border-strong)] bg-[var(--at-elevated)]/80 px-3 py-2 text-xs"
    >
      <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px]">
        <span className="inline-flex items-center gap-1.5 font-medium text-[var(--at-ink)]">
          <ListOrdered className="h-3.5 w-3.5 text-[var(--at-accent)]" />
          待发送队列 ({items.length}/{maxQueueSize})
        </span>
        <span aria-live="polite" className={isPaused ? 'text-amber-600 dark:text-amber-300' : 'text-[var(--at-ink-muted)]'}>
          {statusText}
        </span>
      </div>
      <div className="space-y-1">
        {items.map((item, idx) => {
          const summary = summarizeDraft(item)
          return (
            <div
              key={item.id}
              className="flex items-center justify-between gap-2 rounded-lg border border-[var(--at-border)] bg-[var(--at-surface)] px-2.5 py-1.5"
            >
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <span className="shrink-0 rounded bg-[var(--at-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--at-ink-muted)]">
                  #{idx + 1}
                </span>
                <span className="truncate text-[var(--at-ink)]" title={summary}>
                  {summary}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                {!isStreaming && !disabled && !hasPendingInteraction && onSendNow && (
                  <button
                    type="button"
                    aria-label={`立即发送第 ${idx + 1} 条排队消息`}
                    onClick={() => onSendNow(item.id)}
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--at-accent)] transition hover:opacity-90"
                  >
                    <Send className="h-2.5 w-2.5" />
                    立即发送
                  </button>
                )}
                {onPopForEdit && (
                  <button
                    type="button"
                    aria-label={`撤回编辑第 ${idx + 1} 条排队消息`}
                    onClick={() => onPopForEdit(item.id)}
                    title="撤回至输入框继续编辑"
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border)] px-2 py-0.5 text-[10px] text-[var(--at-ink-secondary)] transition hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)]"
                  >
                    <CornerUpLeft className="h-2.5 w-2.5" />
                    撤回编辑
                  </button>
                )}
                {onRemove && (
                  <button
                    type="button"
                    aria-label={`移除第 ${idx + 1} 条排队消息`}
                    title="从队列中移除"
                    onClick={() => onRemove(item.id)}
                    className="inline-flex items-center rounded-md p-1 text-[var(--at-ink-muted)] transition hover:bg-rose-500/15 hover:text-rose-600 dark:hover:text-rose-300"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
