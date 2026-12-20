import { useState } from 'react'
import { RotateCcw, Trash2, X } from 'lucide-react'
import type { AssetItemDto } from '@atelier/shared'
import { api } from '../../api/client.js'

interface AssetTrashModalProps {
  items: AssetItemDto[]
  onClose: () => void
  onRestore: (asset: AssetItemDto) => Promise<void>
  onDeletePermanent: (asset: AssetItemDto) => Promise<void>
  onEmptyTrash: () => Promise<void>
}

export function AssetTrashModal({
  items,
  onClose,
  onRestore,
  onDeletePermanent,
  onEmptyTrash,
}: AssetTrashModalProps) {
  const [confirmEmpty, setConfirmEmpty] = useState(false)
  const [busy, setBusy] = useState(false)

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex max-h-[82vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[var(--at-border-strong)] bg-[var(--at-surface)] text-[var(--at-ink)] shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--at-border)] px-4 py-3">
          <div className="flex items-center gap-2">
            <Trash2 className="h-4 w-4 text-rose-500" />
            <h3 className="text-sm font-semibold">资产回收站 ({items.length})</h3>
          </div>
          <div className="flex items-center gap-2">
            {items.length > 0 && (
              confirmEmpty ? (
                <div className="flex items-center gap-1.5 text-xs">
                  <span className="text-rose-600 dark:text-rose-300">确认永久清空？</span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true)
                      try {
                        await onEmptyTrash()
                        setConfirmEmpty(false)
                      } finally {
                        setBusy(false)
                      }
                    }}
                    className="rounded-md bg-rose-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-rose-700 disabled:opacity-50"
                  >
                    确认清空
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmEmpty(false)}
                    className="rounded-md border border-[var(--at-border)] px-2 py-1 text-[11px] hover:bg-[var(--at-hover)]"
                  >
                    取消
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmEmpty(true)}
                  className="rounded-md border border-rose-500/35 bg-rose-500/10 px-2.5 py-1 text-xs font-medium text-rose-600 hover:bg-rose-500/20 dark:text-rose-300"
                >
                  清空回收站
                </button>
              )
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1 text-[var(--at-ink-muted)] hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4">
          {items.length === 0 ? (
            <div className="py-12 text-center text-xs text-[var(--at-ink-muted)]">
              回收站为空
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {items.map(item => (
                <div
                  key={item.id}
                  className="flex flex-col overflow-hidden rounded-xl border border-[var(--at-border)] bg-[var(--at-elevated)]"
                >
                  <div className="flex h-32 items-center justify-center bg-black/5 dark:bg-black/30">
                    <img
                      src={api.assetThumbUrl(item.id)}
                      alt={item.fileName}
                      className="max-h-full max-w-full object-contain"
                    />
                  </div>
                  <div className="px-2 py-1.5">
                    <div className="truncate text-[11px] text-[var(--at-ink)]">{item.positivePrompt || item.fileName}</div>
                  </div>
                  <div className="flex items-center justify-between border-t border-[var(--at-border)] px-2 py-1 text-[11px]">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void onRestore(item)}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[var(--at-accent)] hover:bg-[var(--at-accent-soft)]"
                    >
                      <RotateCcw className="h-3 w-3" /> 还原
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void onDeletePermanent(item)}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-rose-600 hover:bg-rose-500/10 dark:text-rose-300"
                    >
                      <Trash2 className="h-3 w-3" /> 彻底删除
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
