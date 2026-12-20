import { useCallback, useEffect, useRef, useState } from 'react'
import { Images } from 'lucide-react'
import type { AssetAspectFilter, AssetItemDto } from '@atelier/shared'
import { api } from '../../api/client.js'
import { AssetMasonryGrid } from './AssetMasonryGrid.js'
import { AssetToolbar } from './AssetToolbar.js'
import { AssetTrashModal } from './AssetTrashModal.js'

interface AssetsPanelProps {
  expanded: boolean
  disabled?: boolean
  latestAsset?: AssetItemDto | null
  onToggleExpand: () => void
  onOpenLightbox: (asset: AssetItemDto) => void
  onRerunAsset: (asset: AssetItemDto) => void
  onAddToChat: (asset: AssetItemDto) => void
  onSaveAsMaterial?: (asset: AssetItemDto) => void
}

const PAGE_SIZE = 40

export function AssetsPanel({
  expanded,
  disabled,
  latestAsset,
  onToggleExpand,
  onOpenLightbox,
  onRerunAsset,
  onAddToChat,
  onSaveAsMaterial,
}: AssetsPanelProps) {
  const [items, setItems] = useState<AssetItemDto[]>([])
  const [total, setTotal] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [workflows, setWorkflows] = useState<string[]>([])
  const [trashItems, setTrashItems] = useState<AssetItemDto[]>([])
  const [trashTotal, setTrashTotal] = useState(0)
  const [trashOpen, setTrashOpen] = useState(false)

  const [q, setQ] = useState('')
  const [workflow, setWorkflow] = useState('')
  const [checkpoint, setCheckpoint] = useState('')
  const [aspect, setAspect] = useState<AssetAspectFilter>('')
  const [favoriteOnly, setFavoriteOnly] = useState(false)
  const [selecting, setSelecting] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(false)
  const [toast, setToast] = useState('')
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const showToast = useCallback((msg: string) => {
    setToast(msg)
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => setToast(''), 2200)
  }, [])

  const fetchAssets = useCallback(async (offset = 0, append = false) => {
    setLoading(true)
    try {
      const res = await api.listAssets({
        q: q.trim() || undefined,
        workflow: workflow || undefined,
        checkpoint: checkpoint.trim() || undefined,
        aspect: aspect || undefined,
        favorite: favoriteOnly || undefined,
        offset,
        limit: PAGE_SIZE,
      })
      setItems(prev => {
        if (!append) return res.items
        const seen = new Set(prev.map(i => i.id))
        return [...prev, ...res.items.filter(i => !seen.has(i.id))]
      })
      setTotal(res.total)
      setHasMore(res.hasMore)
      setWorkflows(res.workflows)
    } catch (err) {
      showToast(err instanceof Error ? err.message : '加载资产失败')
    } finally {
      setLoading(false)
    }
  }, [q, workflow, checkpoint, aspect, favoriteOnly, showToast])

  const fetchTrash = useCallback(async () => {
    try {
      const res = await api.listTrashAssets(0, 60)
      setTrashItems(res.items)
      setTrashTotal(res.total)
    } catch {
      // ignore trash count load errors
    }
  }, [])

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchAssets(0, false)
    }, 180)
    return () => clearTimeout(timer)
  }, [fetchAssets])

  useEffect(() => {
    void fetchTrash()
  }, [fetchTrash])

  // Real-time prepend when a new asset arrives via SSE broadcast.
  useEffect(() => {
    if (!latestAsset) return
    const hasFilters = Boolean(q.trim() || workflow || checkpoint.trim() || aspect || favoriteOnly)
    if (hasFilters) {
      void fetchAssets(0, false)
      return
    }
    setItems(prev => (prev.some(i => i.id === latestAsset.id) ? prev : [latestAsset, ...prev]))
    setTotal(prev => prev + 1)
  }, [latestAsset, q, workflow, checkpoint, aspect, favoriteOnly, fetchAssets])

  const handleToggleFavorite = async (asset: AssetItemDto): Promise<void> => {
    try {
      const updated = await api.toggleAssetFavorite(asset.id, !asset.favorite)
      setItems(prev => {
        if (favoriteOnly && !updated.favorite) return prev.filter(i => i.id !== updated.id)
        return prev.map(i => (i.id === updated.id ? updated : i))
      })
    } catch (err) {
      showToast(err instanceof Error ? err.message : '收藏更新失败')
    }
  }

  const handleTrashOne = async (asset: AssetItemDto): Promise<void> => {
    try {
      await api.trashAsset(asset.id)
      setItems(prev => prev.filter(i => i.id !== asset.id))
      setTotal(prev => Math.max(0, prev - 1))
      void fetchTrash()
      showToast('已移入回收站')
    } catch (err) {
      showToast(err instanceof Error ? err.message : '移入回收站失败')
    }
  }

  const handleBatchTrash = async (): Promise<void> => {
    const ids = [...selectedIds]
    if (ids.length === 0) return
    try {
      const res = await api.trashAssetsBatch(ids)
      const idSet = new Set(ids)
      setItems(prev => prev.filter(i => !idSet.has(i.id)))
      setTotal(prev => Math.max(0, prev - res.trashed))
      setSelectedIds(new Set())
      setSelecting(false)
      void fetchTrash()
      showToast(`已移入回收站（${res.trashed} 项）`)
    } catch (err) {
      showToast(err instanceof Error ? err.message : '批量删除失败')
    }
  }

  return (
    <div className="flex h-full flex-col">
      <AssetToolbar
        q={q}
        workflow={workflow}
        checkpoint={checkpoint}
        aspect={aspect}
        favoriteOnly={favoriteOnly}
        workflows={workflows}
        total={total}
        loadedCount={items.length}
        trashCount={trashTotal}
        selecting={selecting}
        selectedCount={selectedIds.size}
        expanded={expanded}
        loading={loading}
        onChangeQ={setQ}
        onChangeWorkflow={setWorkflow}
        onChangeCheckpoint={setCheckpoint}
        onChangeAspect={setAspect}
        onToggleFavoriteOnly={() => setFavoriteOnly(v => !v)}
        onToggleSelecting={() => {
          setSelecting(v => !v)
          setSelectedIds(new Set())
        }}
        onBatchTrash={() => void handleBatchTrash()}
        onRefresh={() => {
          void fetchAssets(0, false)
          void fetchTrash()
        }}
        onOpenTrash={() => {
          void fetchTrash()
          setTrashOpen(true)
        }}
        onToggleExpand={onToggleExpand}
      />

      {toast && (
        <div className="border-b border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] px-3 py-1.5 text-[11px] text-[var(--at-accent)]">
          {toast}
        </div>
      )}

      <div className="flex-1 overflow-y-auto p-3">
        {items.length === 0 && !loading ? (
          <div className="flex flex-col items-center justify-center py-14 text-center text-xs text-[var(--at-ink-muted)]">
            <Images className="mb-2 h-7 w-7 opacity-45" />
            <div>暂无已入库作品</div>
            <p className="mt-1 max-w-[220px] text-[11px] opacity-80">
              在对话中完成生图后，作品与参数会自动沉淀到这里。
            </p>
          </div>
        ) : (
          <>
            <AssetMasonryGrid
              items={items}
              selecting={selecting}
              selectedIds={selectedIds}
              disabled={disabled}
              onToggleSelect={id => {
                setSelectedIds(prev => {
                  const next = new Set(prev)
                  if (next.has(id)) next.delete(id)
                  else next.add(id)
                  return next
                })
              }}
              onOpenLightbox={onOpenLightbox}
              onRerun={onRerunAsset}
              onToggleFavorite={asset => void handleToggleFavorite(asset)}
              onAddToChat={onAddToChat}
              onTrash={asset => void handleTrashOne(asset)}
              onSaveAsMaterial={onSaveAsMaterial}
              onNotify={showToast}
            />

            {hasMore && (
              <div className="mt-4 flex justify-center">
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void fetchAssets(items.length, true)}
                  className="rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-4 py-1.5 text-xs text-[var(--at-ink-secondary)] transition hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)] disabled:opacity-45"
                >
                  {loading ? '加载中…' : '加载更多'}
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {trashOpen && (
        <AssetTrashModal
          items={trashItems}
          onClose={() => setTrashOpen(false)}
          onRestore={async asset => {
            await api.restoreAsset(asset.id)
            void fetchAssets(0, false)
            void fetchTrash()
          }}
          onDeletePermanent={async asset => {
            await api.deleteAssetPermanent(asset.id)
            void fetchTrash()
          }}
          onEmptyTrash={async () => {
            await api.emptyAssetTrash()
            void fetchTrash()
          }}
        />
      )}
    </div>
  )
}
