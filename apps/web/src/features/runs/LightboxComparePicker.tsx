import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Images, Loader2 } from 'lucide-react'
import { api } from '../../api/client.js'
import { normalizePathKey } from './image-viewport.js'
import type { CompareCandidate } from './image-viewport.js'

interface LightboxComparePickerProps {
  currentPath: string
  candidates: CompareCandidate[]
  selectedPath: string | null
  autoLoadAssets?: boolean
  onSelect: (candidate: CompareCandidate) => void
}

const GROUP_BADGE: Record<CompareCandidate['group'], string> = {
  source: '原图',
  batch: '同批',
  conversation: '对话',
  asset: '资产',
}

export function LightboxComparePicker({
  currentPath,
  candidates,
  selectedPath,
  autoLoadAssets = false,
  onSelect,
}: LightboxComparePickerProps) {
  const [assetCandidates, setAssetCandidates] = useState<CompareCandidate[]>([])
  const [loadingAssets, setLoadingAssets] = useState(false)
  const [assetsLoaded, setAssetsLoaded] = useState(false)
  const [loadError, setLoadError] = useState('')
  const reqIdRef = useRef(0)
  const autoAttemptedPathRef = useRef<string | null>(null)

  useEffect(() => {
    reqIdRef.current += 1
    autoAttemptedPathRef.current = null
    setAssetCandidates([])
    setAssetsLoaded(false)
    setLoadingAssets(false)
    setLoadError('')
  }, [currentPath])

  useEffect(() => () => {
    reqIdRef.current += 1
  }, [])

  const loadRecentAssets = useCallback(async () => {
    const reqId = ++reqIdRef.current
    setLoadingAssets(true)
    setLoadError('')
    try {
      const res = await api.listAssets({ limit: 16 })
      if (reqId !== reqIdRef.current) return
      const mapped: CompareCandidate[] = []
      for (const item of res.items) {
        if (item.kind !== 'image') continue
        mapped.push({
          id: `asset:${item.id}`,
          label: item.workflowId || item.fileName || '资产库图片',
          group: 'asset',
          filePath: item.filePath,
          subtitle: item.fileName,
        })
      }
      setAssetCandidates(mapped)
      setAssetsLoaded(true)
    } catch (err) {
      if (reqId !== reqIdRef.current) return
      setLoadError(err instanceof Error ? err.message : '加载资产库失败')
    } finally {
      if (reqId === reqIdRef.current) setLoadingAssets(false)
    }
  }, [])

  // Auto-load at most once per currentPath; never retry automatically on error.
  useEffect(() => {
    if (!autoLoadAssets || assetsLoaded || loadingAssets || loadError) return
    if (autoAttemptedPathRef.current === currentPath) return
    autoAttemptedPathRef.current = currentPath
    void loadRecentAssets()
  }, [autoLoadAssets, assetsLoaded, loadingAssets, loadError, currentPath, loadRecentAssets])

  const allItems = useMemo(() => {
    const seen = new Set<string>()
    const curKey = normalizePathKey(currentPath)
    if (curKey) seen.add(curKey)
    const merged: CompareCandidate[] = []
    for (const item of [...candidates, ...assetCandidates]) {
      const key = normalizePathKey(item.filePath)
      if (!key || seen.has(key)) continue
      seen.add(key)
      merged.push(item)
    }
    return merged
  }, [currentPath, candidates, assetCandidates])

  const selectedKey = selectedPath ? normalizePathKey(selectedPath) : ''

  return (
    <div className="flex w-full items-center gap-2 overflow-x-auto border-t border-[var(--at-border)] bg-[var(--at-surface)]/95 px-3 py-2 text-[11px]">
      <span className="shrink-0 font-medium text-[var(--at-ink-secondary)]">对比图 A：</span>
      <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto pb-0.5">
        {allItems.map(item => {
          const active = selectedKey !== '' && selectedKey === normalizePathKey(item.filePath)
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={active}
              onClick={() => onSelect(item)}
              className={`group flex shrink-0 items-center gap-1.5 rounded-lg border px-1.5 py-1 text-left transition ${
                active
                  ? 'border-[var(--at-accent)] bg-[var(--at-accent-soft)] text-[var(--at-accent)]'
                  : 'border-[var(--at-border)] bg-[var(--at-elevated)] text-[var(--at-ink)] hover:border-[var(--at-border-strong)]'
              }`}
              title={item.subtitle || item.label}
            >
              <img
                src={api.mediaUrl(item.filePath)}
                alt={item.label}
                className="h-7 w-7 shrink-0 rounded object-cover"
              />
              <div className="max-w-[104px] leading-tight">
                <div className="truncate text-[10px] font-medium">{item.label}</div>
                <div className="text-[9px] text-[var(--at-ink-muted)]">{GROUP_BADGE[item.group]}</div>
              </div>
            </button>
          )
        })}

        {!assetsLoaded && (
          <button
            type="button"
            disabled={loadingAssets}
            onClick={() => void loadRecentAssets()}
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-dashed border-[var(--at-border-strong)] px-2.5 py-1.5 text-[11px] text-[var(--at-ink-secondary)] transition hover:border-[var(--at-accent)] hover:text-[var(--at-accent)] disabled:opacity-50"
          >
            {loadingAssets ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Images className="h-3.5 w-3.5" />}
            {loadError ? '重试加载资产库' : '从资产库选图'}
          </button>
        )}

        {allItems.length === 0 && assetsLoaded && !loadingAssets && !loadError && (
          <span className="text-[11px] text-[var(--at-ink-muted)]">暂无其他可对比图片</span>
        )}
        {loadError && (
          <span role="alert" className="text-[11px] text-rose-600 dark:text-rose-400">{loadError}</span>
        )}
      </div>
    </div>
  )
}
