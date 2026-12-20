import { useRef } from 'react'
import { Download, Layers, Maximize2, Minimize2, Plus, Search, Upload } from 'lucide-react'
import type { MaterialPackManifestDto, MaterialRole } from '@atelier/shared'
import { api } from '../../api/client.js'
import { MATERIAL_ROLE_LABELS } from './crop-style.js'

interface MaterialFilterBarProps {
  packs: MaterialPackManifestDto[]
  activePack: string
  viewMode: 'entries' | 'collections'
  query: string
  role: MaterialRole | ''
  category: string
  subcategory: string
  onlySafe: boolean
  expanded: boolean
  total: number
  loadedCount: number
  onSelectPack: (packId: string) => void
  onChangeViewMode: (mode: 'entries' | 'collections') => void
  onChangeQuery: (q: string) => void
  onChangeRole: (role: MaterialRole | '') => void
  onChangeCategory: (cat: string) => void
  onChangeSubcategory: (sub: string) => void
  onToggleOnlySafe: () => void
  onToggleExpand?: () => void
  onNewEntry: () => void
  onNewCollection: () => void
  onImportFile: (file: File) => void
}

const ALL_ROLES = Object.keys(MATERIAL_ROLE_LABELS) as MaterialRole[]

export function MaterialFilterBar({
  packs,
  activePack,
  viewMode,
  query,
  role,
  category,
  subcategory,
  onlySafe,
  expanded,
  total,
  loadedCount,
  onSelectPack,
  onChangeViewMode,
  onChangeQuery,
  onChangeRole,
  onChangeCategory,
  onChangeSubcategory,
  onToggleOnlySafe,
  onToggleExpand,
  onNewEntry,
  onNewCollection,
  onImportFile,
}: MaterialFilterBarProps) {
  const importInputRef = useRef<HTMLInputElement>(null)
  const currentPack = packs.find(p => p.id === activePack)
  const facets = currentPack?.facets ?? []
  const currentFacet = facets.find(f => f.name === category)
  const subCategories = currentFacet?.children ? Object.keys(currentFacet.children) : []
  const hasCollections = activePack === 'all'
    ? packs.some(p => p.collectionCount > 0)
    : (currentPack?.collectionCount ?? 0) > 0 || activePack === 'personal'

  return (
    <div className="space-y-2 border-b border-[var(--at-border)] px-3 py-2.5 text-xs">
      {/* 头部标题 + 宽屏切换 */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[11px] text-[var(--at-ink-muted)]">
          <span className="font-semibold text-[var(--at-ink)]">素材库</span>
          <span className="font-mono">{loadedCount} / {total}</span>
        </div>

        <div className="flex items-center gap-1">
          {hasCollections && (
            <div className="inline-flex overflow-hidden rounded-md border border-[var(--at-border)] bg-[var(--at-surface)]">
              <button
                type="button"
                onClick={() => onChangeViewMode('entries')}
                className={`px-2 py-0.5 text-[11px] ${viewMode === 'entries' ? 'bg-[var(--at-accent-soft)] font-medium text-[var(--at-accent)]' : 'text-[var(--at-ink-secondary)]'}`}
              >
                条目
              </button>
              <button
                type="button"
                onClick={() => onChangeViewMode('collections')}
                className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] ${viewMode === 'collections' ? 'bg-[var(--at-accent-soft)] font-medium text-[var(--at-accent)]' : 'text-[var(--at-ink-secondary)]'}`}
              >
                <Layers className="h-3 w-3" />
                组合卡
              </button>
            </div>
          )}

          {onToggleExpand && (
            <button
              type="button"
              title={expanded ? '收起回侧边栏' : '展开宽屏素材库'}
              onClick={onToggleExpand}
              className="rounded-md border border-[var(--at-border)] bg-[var(--at-surface)] p-1 text-[var(--at-ink-secondary)] transition hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)]"
            >
              {expanded ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            </button>
          )}
        </div>
      </div>

      {/* 子库切换条 */}
      <div className="flex flex-wrap gap-1">
        <button
          type="button"
          onClick={() => onSelectPack('all')}
          className={`rounded-md border px-2 py-0.5 text-[11px] transition ${
            activePack === 'all'
              ? 'border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] font-medium text-[var(--at-accent)]'
              : 'border-[var(--at-border)] bg-[var(--at-surface)] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]'
          }`}
        >
          全部
        </button>
        {packs.map(p => (
          <button
            key={p.id}
            type="button"
            onClick={() => onSelectPack(p.id)}
            className={`rounded-md border px-2 py-0.5 text-[11px] transition ${
              activePack === p.id
                ? 'border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] font-medium text-[var(--at-accent)]'
                : 'border-[var(--at-border)] bg-[var(--at-surface)] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]'
            }`}
          >
            {p.name}
            <span className="ml-1 font-mono text-[10px] opacity-70">{p.count}</span>
          </button>
        ))}
      </div>

      {/* 个人素材库专属操作条 */}
      {activePack === 'personal' && (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <button
            type="button"
            onClick={onNewEntry}
            className="inline-flex items-center gap-1 rounded-md bg-[var(--at-accent)] px-2 py-1 text-[11px] font-medium text-[var(--at-accent-fg)] hover:bg-[var(--at-accent-hover)]"
          >
            <Plus className="h-3 w-3" /> 新建素材
          </button>
          <button
            type="button"
            onClick={onNewCollection}
            className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2 py-1 text-[11px] text-[var(--at-ink)] hover:bg-[var(--at-hover)]"
          >
            <Layers className="h-3 w-3" /> 新建组合卡
          </button>
          <input
            ref={importInputRef}
            type="file"
            accept=".zip,.json,application/zip,application/json"
            className="hidden"
            onChange={e => {
              const f = e.target.files?.[0]
              if (f) onImportFile(f)
              e.target.value = ''
            }}
          />
          <button
            type="button"
            onClick={() => importInputRef.current?.click()}
            className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border)] bg-[var(--at-surface)] px-2 py-1 text-[11px] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]"
          >
            <Upload className="h-3 w-3" /> 导入包
          </button>
          <a
            href={api.exportPersonalMaterialsUrl()}
            download="atelier-personal-materials.zip"
            className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border)] bg-[var(--at-surface)] px-2 py-1 text-[11px] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]"
          >
            <Download className="h-3 w-3" /> 导出 ZIP
          </a>
        </div>
      )}

      {/* 搜索框 */}
      <div className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--at-ink-muted)]" />
        <input
          value={query}
          onChange={e => onChangeQuery(e.target.value)}
          placeholder="搜索素材名称 / 提示词 / 标签…"
          className="w-full rounded-lg border border-[var(--at-border)] bg-[var(--at-surface)] py-1.5 pl-7 pr-2.5 text-xs text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
        />
      </div>

      {/* 筛选下拉与安全开关 */}
      {viewMode === 'entries' && (
        <div className="flex flex-wrap items-center gap-1.5">
          <select
            aria-label="按角色筛选"
            value={role}
            onChange={e => onChangeRole(e.target.value as MaterialRole | '')}
            className="rounded-md border border-[var(--at-border)] bg-[var(--at-surface)] px-2 py-1 text-[11px] text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
          >
            <option value="">全部角色</option>
            {ALL_ROLES.map(r => (
              <option key={r} value={r}>{MATERIAL_ROLE_LABELS[r]}</option>
            ))}
          </select>

          {facets.length > 0 && (
            <select
              aria-label="按分类筛选"
              value={category}
              onChange={e => {
                onChangeCategory(e.target.value)
                onChangeSubcategory('')
              }}
              className="max-w-[130px] rounded-md border border-[var(--at-border)] bg-[var(--at-surface)] px-2 py-1 text-[11px] text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
            >
              <option value="">全部分类</option>
              {facets.map(f => (
                <option key={f.name} value={f.name}>{f.name} ({f.count})</option>
              ))}
            </select>
          )}

          {subCategories.length > 0 && (
            <select
              aria-label="按二级分类筛选"
              value={subcategory}
              onChange={e => onChangeSubcategory(e.target.value)}
              className="max-w-[130px] rounded-md border border-[var(--at-border)] bg-[var(--at-surface)] px-2 py-1 text-[11px] text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
            >
              <option value="">全部子类</option>
              {subCategories.map(sub => (
                <option key={sub} value={sub}>{sub}</option>
              ))}
            </select>
          )}

          <label className="ml-auto inline-flex cursor-pointer items-center gap-1 text-[11px] text-[var(--at-ink-secondary)]">
            <input type="checkbox" checked={onlySafe} onChange={onToggleOnlySafe} className="accent-[var(--at-accent)]" />
            只看常规
          </label>
        </div>
      )}
    </div>
  )
}
