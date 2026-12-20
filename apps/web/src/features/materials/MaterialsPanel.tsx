import { useCallback, useEffect, useRef, useState } from 'react'
import { FolderKanban } from 'lucide-react'
import type {
  MaterialCollectionHitDto,
  MaterialHitDto,
  MaterialPackManifestDto,
  MaterialRole,
} from '@atelier/shared'
import { api } from '../../api/client.js'
import { CollectionEditorModal } from './CollectionEditorModal.js'
import { CollectionGrid } from './CollectionGrid.js'
import { collectionToRefSelection, entryToRefSelection } from './crop-style.js'
import type { MaterialRefSelection } from './crop-style.js'
import { MaterialCard } from './MaterialCard.js'
import { MaterialDetailModal } from './MaterialDetailModal.js'
import { MaterialFilterBar } from './MaterialFilterBar.js'
import { PersonalMaterialModal } from './PersonalMaterialModal.js'
import type { PersonalMaterialInitial } from './PersonalMaterialModal.js'

interface MaterialsPanelProps {
  expanded: boolean
  refreshVersion?: number
  onToggleExpand: () => void
  onAddMaterialToChat: (selection: MaterialRefSelection) => void
}

const PAGE_SIZE = 40

export function MaterialsPanel({
  expanded,
  refreshVersion = 0,
  onToggleExpand,
  onAddMaterialToChat,
}: MaterialsPanelProps) {
  const [packs, setPacks] = useState<MaterialPackManifestDto[]>([])
  const [activePack, setActivePack] = useState('all')
  const [viewMode, setViewMode] = useState<'entries' | 'collections'>('entries')
  const [query, setQuery] = useState('')
  const [role, setRole] = useState<MaterialRole | ''>('')
  const [category, setCategory] = useState('')
  const [subcategory, setSubcategory] = useState('')
  const [onlySafe, setOnlySafe] = useState(false)

  const [items, setItems] = useState<MaterialHitDto[]>([])
  const [total, setTotal] = useState(0)
  const [collections, setCollections] = useState<MaterialCollectionHitDto[]>([])
  const [collectionsTotal, setCollectionsTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [busyRef, setBusyRef] = useState('')
  const [toast, setToast] = useState('')

  const [detailEntry, setDetailEntry] = useState<MaterialHitDto | null>(null)
  const [detailCol, setDetailCol] = useState<MaterialCollectionHitDto | null>(null)
  const [editorInitial, setEditorInitial] = useState<PersonalMaterialInitial | null>(null)
  const [colEditorTarget, setColEditorTarget] = useState<MaterialCollectionHitDto | null | undefined>(undefined)

  const seqRef = useRef(0)
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const showToast = useCallback((msg: string) => {
    setToast(msg)
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => setToast(''), 2600)
  }, [])

  const refreshPacks = useCallback(async () => {
    const res = await api.listMaterialPacks()
    setPacks(res.packs)
    return res.packs
  }, [])

  const fetchEntries = useCallback(async (offset = 0, append = false) => {
    const seq = ++seqRef.current
    setLoading(true)
    try {
      const res = await api.searchMaterials({
        pack: activePack,
        q: query.trim() || undefined,
        role: role || undefined,
        category: category || undefined,
        subcategory: subcategory || undefined,
        safe: onlySafe || undefined,
        limit: PAGE_SIZE,
        offset,
      })
      if (seq !== seqRef.current) return
      setItems(prev => (append ? [...prev, ...res.items] : res.items))
      setTotal(res.total)
    } catch (err) {
      if (seq === seqRef.current) showToast(err instanceof Error ? err.message : '加载素材失败')
    } finally {
      if (seq === seqRef.current) setLoading(false)
    }
  }, [activePack, query, role, category, subcategory, onlySafe, showToast])

  const fetchCollections = useCallback(async () => {
    const seq = ++seqRef.current
    setLoading(true)
    try {
      const res = await api.listMaterialCollections({
        pack: activePack,
        q: query.trim() || undefined,
        limit: 100,
        offset: 0,
      })
      if (seq !== seqRef.current) return
      setCollections(res.items)
      setCollectionsTotal(res.total)
    } catch (err) {
      if (seq === seqRef.current) showToast(err instanceof Error ? err.message : '加载组合卡失败')
    } finally {
      if (seq === seqRef.current) setLoading(false)
    }
  }, [activePack, query, showToast])

  useEffect(() => {
    void refreshPacks().catch(() => {})
  }, [refreshPacks, refreshVersion])

  useEffect(() => {
    const timer = setTimeout(() => {
      if (viewMode === 'collections') void fetchCollections()
      else void fetchEntries(0, false)
    }, 180)
    return () => clearTimeout(timer)
  }, [viewMode, fetchEntries, fetchCollections, refreshVersion])

  const refreshAll = useCallback(() => {
    void refreshPacks().catch(() => {})
    if (viewMode === 'collections') void fetchCollections()
    else void fetchEntries(0, false)
  }, [refreshPacks, viewMode, fetchCollections, fetchEntries])

  const handleCollectEntry = async (item: MaterialHitDto, slot?: string): Promise<void> => {
    setBusyRef(item.ref)
    try {
      const res = await api.createPersonalMaterial({
        role: item.role,
        name: item.name,
        en: item.en,
        subtitle: item.subtitle,
        description: item.description,
        taxonomy: item.taxonomy,
        tags: item.tags,
        prompt: item.prompt,
        negativePrompt: item.negativePrompt,
        adult: item.adult,
        fromMaterialRef: item.ref,
        ...(slot ? { fromMaterialSlot: slot } : {}),
      })
      showToast(res.note ?? `已将「${item.name}」收进我的素材`)
      refreshAll()
    } catch (err) {
      showToast(err instanceof Error ? err.message : '收藏到个人素材失败')
    } finally {
      setBusyRef('')
    }
  }

  const handleDeleteEntry = async (item: MaterialHitDto): Promise<void> => {
    if (!window.confirm(`确定删除个人素材「${item.name}」吗？此操作不可撤销。`)) return
    try {
      await api.deletePersonalMaterial(item.id)
      showToast(`已删除「${item.name}」`)
      refreshAll()
    } catch (err) {
      showToast(err instanceof Error ? err.message : '删除素材失败')
    }
  }

  const handleDeleteCollection = async (col: MaterialCollectionHitDto): Promise<void> => {
    if (!window.confirm(`确定删除组合卡「${col.name}」吗？`)) return
    try {
      await api.deletePersonalCollection(col.id)
      showToast(`已删除组合卡「${col.name}」`)
      refreshAll()
    } catch (err) {
      showToast(err instanceof Error ? err.message : '删除组合卡失败')
    }
  }

  const handleImportFile = async (file: File): Promise<void> => {
    try {
      const res = await api.importPersonalMaterials(file, 'merge')
      showToast(`导入完成：新增 ${res.added} 条，跳过 ${res.skipped} 条，组合卡 ${res.collectionsAdded} 套`)
      refreshAll()
    } catch (err) {
      showToast(err instanceof Error ? err.message : '导入素材包失败')
    }
  }

  return (
    <div className="flex h-full flex-col">
      <MaterialFilterBar
        packs={packs}
        activePack={activePack}
        viewMode={viewMode}
        query={query}
        role={role}
        category={category}
        subcategory={subcategory}
        onlySafe={onlySafe}
        expanded={expanded}
        total={viewMode === 'collections' ? collectionsTotal : total}
        loadedCount={viewMode === 'collections' ? collections.length : items.length}
        onSelectPack={nextPack => {
          setActivePack(nextPack)
          setCategory('')
          setSubcategory('')
          if (nextPack !== 'all') {
            const meta = packs.find(p => p.id === nextPack)
            if (viewMode === 'collections' && (meta?.collectionCount ?? 0) === 0 && nextPack !== 'personal') {
              setViewMode('entries')
            }
          }
        }}
        onChangeViewMode={setViewMode}
        onChangeQuery={setQuery}
        onChangeRole={setRole}
        onChangeCategory={setCategory}
        onChangeSubcategory={setSubcategory}
        onToggleOnlySafe={() => setOnlySafe(v => !v)}
        onToggleExpand={onToggleExpand}
        onNewEntry={() => setEditorInitial({ mode: 'create' })}
        onNewCollection={() => setColEditorTarget(null)}
        onImportFile={file => void handleImportFile(file)}
      />

      {toast && (
        <div className="border-b border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] px-3 py-1.5 text-[11px] text-[var(--at-accent)]">
          {toast}
        </div>
      )}

      <div className="flex-1 overflow-y-auto p-3">
        {viewMode === 'collections' ? (
          <CollectionGrid
            items={collections}
            onOpen={col => setDetailCol(col)}
            onAddToChat={col => onAddMaterialToChat(collectionToRefSelection(col))}
            onClone={col => setColEditorTarget({ ...col, packId: 'clone' })}
            onEdit={col => setColEditorTarget(col)}
            onDelete={col => void handleDeleteCollection(col)}
          />
        ) : items.length === 0 && !loading ? (
          <div className="flex flex-col items-center justify-center py-14 text-center text-xs text-[var(--at-ink-muted)]">
            <FolderKanban className="mb-2 h-7 w-7 opacity-45" />
            <div>{activePack === 'personal' ? '还没有个人素材' : '没有匹配的素材'}</div>
            {activePack === 'personal' && (
              <p className="mt-1 max-w-[220px] text-[11px] opacity-80">
                点击上方「新建素材」或「导入包」（兼容 dsh ZIP），也可从资产库一键收藏沉淀。
              </p>
            )}
          </div>
        ) : (
          <>
            <div className={`grid gap-2.5 ${expanded ? 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5' : 'grid-cols-2'}`}>
              {items.map(item => (
                <MaterialCard
                  key={item.ref}
                  item={item}
                  showPackBadge={activePack === 'all'}
                  busy={busyRef === item.ref}
                  onOpen={setDetailEntry}
                  onAddToChat={it => onAddMaterialToChat(entryToRefSelection(it))}
                  onCollect={it => void handleCollectEntry(it)}
                  onEdit={it => setEditorInitial({ mode: 'edit', entry: it })}
                  onDelete={it => void handleDeleteEntry(it)}
                  onCopyPrompt={it => {
                    if (!it.prompt) return
                    void navigator.clipboard?.writeText(it.prompt).then(() => showToast('已复制提示词')).catch(() => {})
                  }}
                />
              ))}
            </div>

            {items.length < total && (
              <div className="mt-4 flex justify-center">
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void fetchEntries(items.length, true)}
                  className="rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-4 py-1.5 text-xs text-[var(--at-ink-secondary)] hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)] disabled:opacity-45"
                >
                  {loading ? '加载中…' : '加载更多'}
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {(detailEntry || detailCol) && (
        <MaterialDetailModal
          entry={detailEntry ?? undefined}
          collection={detailCol ?? undefined}
          onClose={() => {
            setDetailEntry(null)
            setDetailCol(null)
          }}
          onAddEntryToChat={(it, slot) => onAddMaterialToChat(entryToRefSelection(it, slot))}
          onAddCollectionToChat={col => onAddMaterialToChat(collectionToRefSelection(col))}
          onCollectEntry={(it, slot) => void handleCollectEntry(it, slot)}
          onCloneCollection={col => setColEditorTarget({ ...col, packId: 'clone' })}
        />
      )}

      {editorInitial && (
        <PersonalMaterialModal
          initial={editorInitial}
          onClose={() => setEditorInitial(null)}
          onSaved={msg => {
            if (msg) showToast(msg)
            refreshAll()
          }}
        />
      )}

      {colEditorTarget !== undefined && (
        <CollectionEditorModal
          initial={colEditorTarget}
          onClose={() => setColEditorTarget(undefined)}
          onSaved={() => {
            showToast('组合卡已保存')
            refreshAll()
          }}
        />
      )}
    </div>
  )
}
