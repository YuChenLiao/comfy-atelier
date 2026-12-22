import { useCallback, useEffect, useRef, useState } from 'react'
import { Images } from 'lucide-react'
import type { AssetAspectFilter, AssetItemDto } from '@atelier/shared'
import { api } from '../../api/client.js'
import { Banner, useTransientMessage } from '../../components/index.js'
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
  onDirectRunAsset?: (asset: AssetItemDto) => void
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
  onDirectRunAsset,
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
  const [stripMetadata, setStripMetadata] = useState(false)
  const [batchBusy, setBatchBusy] = useState(false)
  const [exportingZip, setExportingZip] = useState(false)
  const [loading, setLoading] = useState(false)
  const { message: toast, show: showToast } = useTransientMessage(2200)

  const fetchSeqRef = useRef(0)
  const lastHandledAssetIdRef = useRef<string | null>(null)
  const zipAbortRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      zipAbortRef.current?.abort()
    }
  }, [])

  const fetchAssets = useCallback(async (offset = 0, append = false) => {
    const seq = ++fetchSeqRef.current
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
      if (seq !== fetchSeqRef.current || !mountedRef.current) return
      setItems(prev => {
        if (!append) return res.items
        const seen = new Set(prev.map(i => i.id))
        return [...prev, ...res.items.filter(i => !seen.has(i.id))]
      })
      if (!append) {
        const validSet = new Set(res.items.map(i => i.id))
        setSelectedIds(prev => {
          if (prev.size === 0) return prev
          const pruned = new Set([...prev].filter(id => validSet.has(id)))
          return pruned.size === prev.size ? prev : pruned
        })
      }
      setTotal(res.total)
      setHasMore(res.hasMore)
      setWorkflows(res.workflows)
    } catch (err) {
      if (seq === fetchSeqRef.current && mountedRef.current) {
        showToast(err instanceof Error ? err.message : '加载资产失败')
      }
    } finally {
      if (seq === fetchSeqRef.current && mountedRef.current) setLoading(false)
    }
  }, [q, workflow, checkpoint, aspect, favoriteOnly, showToast])

  const filterStateRef = useRef({ hasFilters: false, fetchAssets })
  filterStateRef.current = {
    hasFilters: Boolean(q.trim() || workflow || checkpoint.trim() || aspect || favoriteOnly),
    fetchAssets,
  }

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

  // Real-time prepend once per newly arrived SSE asset (never re-fires on filter edits).
  useEffect(() => {
    if (!latestAsset || latestAsset.id === lastHandledAssetIdRef.current) return
    lastHandledAssetIdRef.current = latestAsset.id
    if (filterStateRef.current.hasFilters) {
      void filterStateRef.current.fetchAssets(0, false)
      return
    }
    setItems(prev => {
      if (prev.some(i => i.id === latestAsset.id)) return prev
      setTotal(t => t + 1)
      return [latestAsset, ...prev]
    })
  }, [latestAsset])

  const handleToggleFavorite = async (asset: AssetItemDto): Promise<void> => {
    try {
      const updated = await api.toggleAssetFavorite(asset.id, !asset.favorite)
      setItems(prev => {
        if (favoriteOnly && !updated.favorite) return prev.filter(i => i.id !== updated.id)
        return prev.map(i => (i.id === updated.id ? updated : i))
      })
      if (favoriteOnly && !updated.favorite) {
        setSelectedIds(prev => {
          if (!prev.has(updated.id)) return prev
          const next = new Set(prev)
          next.delete(updated.id)
          return next
        })
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '收藏更新失败')
    }
  }

  const handleTrashOne = async (asset: AssetItemDto): Promise<void> => {
    try {
      await api.trashAsset(asset.id)
      setItems(prev => prev.filter(i => i.id !== asset.id))
      setSelectedIds(prev => {
        if (!prev.has(asset.id)) return prev
        const next = new Set(prev)
        next.delete(asset.id)
        return next
      })
      setTotal(prev => Math.max(0, prev - 1))
      void fetchTrash()
      showToast('已移入回收站')
    } catch (err) {
      showToast(err instanceof Error ? err.message : '移入回收站失败')
    }
  }

  const handleBatchTrash = async (): Promise<void> => {
    const ids = [...selectedIds]
    if (ids.length === 0 || batchBusy || exportingZip) return
    setBatchBusy(true)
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
    } finally {
      if (mountedRef.current) setBatchBusy(false)
    }
  }

  const handleToggleSelectAll = (): void => {
    if (batchBusy || exportingZip) return
    const allLoadedSelected = items.length > 0 && items.every(i => selectedIds.has(i.id))
    if (allLoadedSelected) {
      setSelectedIds(new Set())
    } else {
      setSelectedIds(new Set(items.map(i => i.id)))
    }
  }

  const handleBatchFavorite = async (favorite: boolean): Promise<void> => {
    const ids = [...selectedIds]
    if (ids.length === 0 || batchBusy || exportingZip) return
    setBatchBusy(true)
    try {
      const res = await api.favoriteAssetsBatch(ids, favorite)
      const idSet = new Set(ids)
      setItems(prev => {
        if (favoriteOnly && !favorite) return prev.filter(i => !idSet.has(i.id))
        return prev.map(i => (idSet.has(i.id) ? { ...i, favorite } : i))
      })
      if (favoriteOnly && !favorite) {
        setTotal(prev => Math.max(0, prev - res.updated))
        setSelectedIds(prev => new Set([...prev].filter(id => !idSet.has(id))))
      }
      showToast(favorite ? `已收藏 ${res.updated} 项` : `已取消收藏 ${res.updated} 项`)
    } catch (err) {
      showToast(err instanceof Error ? err.message : '批量收藏更新失败')
    } finally {
      if (mountedRef.current) setBatchBusy(false)
    }
  }

  const handleBatchExportZip = async (): Promise<void> => {
    const ids = [...selectedIds]
    if (ids.length === 0 || batchBusy || exportingZip) return
    setExportingZip(true)
    const ac = new AbortController()
    zipAbortRef.current = ac
    try {
      const { blob, filename, exportedCount } = await api.exportAssetsZip(ids, stripMetadata, ac.signal)
      if (!mountedRef.current || ac.signal.aborted) return
      const url = URL.createObjectURL(blob)
      try {
        const a = document.createElement('a')
        a.href = url
        a.download = filename
        a.style.display = 'none'
        document.body.appendChild(a)
        a.click()
        document.body.removeChild(a)
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 1000)
      }
      showToast(
        stripMetadata
          ? `已打包下载 ${exportedCount} 个资产（已去除元数据）`
          : `已打包下载 ${exportedCount} 个资产`,
      )
    } catch (err) {
      if (mountedRef.current && !ac.signal.aborted) {
        showToast(err instanceof Error ? err.message : '打包下载失败')
      }
    } finally {
      if (zipAbortRef.current === ac) zipAbortRef.current = null
      if (mountedRef.current) setExportingZip(false)
    }
  }

  const selectedItems = items.filter(i => selectedIds.has(i.id))
  const allSelected = items.length > 0 && selectedItems.length === items.length
  const allSelectedFavorited = selectedItems.length > 0 && selectedItems.every(i => i.favorite)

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
        allSelected={allSelected}
        allSelectedFavorited={allSelectedFavorited}
        stripMetadata={stripMetadata}
        batchBusy={batchBusy}
        exportingZip={exportingZip}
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
        onToggleSelectAll={handleToggleSelectAll}
        onBatchFavorite={fav => void handleBatchFavorite(fav)}
        onBatchExportZip={() => void handleBatchExportZip()}
        onToggleStripMetadata={() => setStripMetadata(v => !v)}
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

      {toast && <Banner tone="info" variant="strip" message={toast} />}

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
                if (batchBusy || exportingZip) return
                setSelectedIds(prev => {
                  const next = new Set(prev)
                  if (next.has(id)) next.delete(id)
                  else next.add(id)
                  return next
                })
              }}
              onOpenLightbox={onOpenLightbox}
              onRerun={onRerunAsset}
              onDirectRun={onDirectRunAsset}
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
