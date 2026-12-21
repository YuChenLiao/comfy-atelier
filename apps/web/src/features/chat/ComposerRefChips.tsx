import { Film, Layers, Music, Paintbrush, Sparkles, X } from 'lucide-react'
import type { AssetItemDto } from '@atelier/shared'
import { api } from '../../api/client.js'
import { cropViewportStyle, MATERIAL_ROLE_LABELS, materialRefKey } from '../materials/index.js'
import type { MaterialRefSelection } from '../materials/index.js'
import type { RegionEditDraft } from '../runs/index.js'

export interface AttachedMediaItem {
  uploadId: string
  path: string
  name: string
  mime: string
}

interface ComposerRefChipsProps {
  assetRefs: AssetItemDto[]
  materialRefs: MaterialRefSelection[]
  regionEdits?: RegionEditDraft[]
  attachments: AttachedMediaItem[]
  onRemoveAssetRef: (id: string) => void
  onRemoveMaterialRef: (key: string) => void
  onRemoveRegionEdit?: (id: string) => void
  onRemoveAttachment: (index: number) => void
}

export function ComposerRefChips({
  assetRefs,
  materialRefs,
  regionEdits = [],
  attachments,
  onRemoveAssetRef,
  onRemoveMaterialRef,
  onRemoveRegionEdit,
  onRemoveAttachment,
}: ComposerRefChipsProps) {
  if (assetRefs.length === 0 && materialRefs.length === 0 && regionEdits.length === 0 && attachments.length === 0) return null

  return (
    <div className="mb-2 flex flex-wrap gap-2 px-1">
      {assetRefs.map(asset => (
        <div
          key={`asset:${asset.id}`}
          title={asset.positivePrompt || asset.fileName}
          className="inline-flex max-w-[260px] items-center gap-2 rounded-lg border border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] py-1 pl-1 pr-2 text-xs text-[var(--at-ink)]"
        >
          {asset.kind === 'image' ? (
            <img
              src={api.assetThumbUrl(asset.id)}
              alt={asset.fileName}
              className="h-9 w-9 shrink-0 rounded-md object-cover"
            />
          ) : (
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-[var(--at-surface)] text-[var(--at-accent)]">
              <Sparkles className="h-4 w-4" />
            </div>
          )}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1 text-[11px] font-medium text-[var(--at-accent)]">
              <span>引用</span>
              <span className="truncate text-[var(--at-ink)]">{asset.workflowId || asset.fileName}</span>
            </div>
            <div className="truncate text-[10px] text-[var(--at-ink-muted)]">
              {asset.width && asset.height ? `${asset.width}×${asset.height}` : asset.fileName}
              {asset.seed ? ` · seed ${asset.seed}` : ''}
            </div>
          </div>
          <button
            type="button"
            title="移除引用"
            aria-label="移除引用"
            onClick={() => onRemoveAssetRef(asset.id)}
            className="rounded p-0.5 text-[var(--at-ink-muted)] hover:text-rose-500"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      ))}

      {materialRefs.map(mat => {
        const key = materialRefKey(mat)
        const roleLabel = mat.kind === 'collection'
          ? '组合卡'
          : (mat.role ? MATERIAL_ROLE_LABELS[mat.role] : mat.packName)
        return (
          <div
            key={key}
            title={`${mat.name} (${mat.ref})`}
            className="inline-flex max-w-[260px] items-center gap-2 rounded-lg border border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] py-1 pl-1 pr-2 text-xs text-[var(--at-ink)]"
          >
            {mat.hasImage && mat.imageUrl ? (
              mat.crop ? (
                <div
                  aria-label={mat.name}
                  style={cropViewportStyle(mat.imageUrl, mat.crop, 1)}
                  className="h-9 w-9 shrink-0 rounded-md"
                />
              ) : (
                <img
                  src={mat.imageUrl}
                  alt={mat.name}
                  className="h-9 w-9 shrink-0 rounded-md object-cover"
                />
              )
            ) : (
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-[var(--at-surface)] text-[var(--at-accent)]">
                {mat.kind === 'collection' ? <Layers className="h-4 w-4" /> : <Sparkles className="h-4 w-4" />}
              </div>
            )}
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1 text-[11px] font-medium text-[var(--at-accent)]">
                <span>素材</span>
                <span className="truncate text-[var(--at-ink)]">{mat.name}</span>
              </div>
              <div className="truncate text-[10px] text-[var(--at-ink-muted)]">
                {roleLabel}{mat.slotLabel ? ` · ${mat.slotLabel}` : ''}
              </div>
            </div>
            <button
              type="button"
              title="移除素材引用"
              aria-label="移除素材引用"
              onClick={() => onRemoveMaterialRef(key)}
              className="rounded p-0.5 text-[var(--at-ink-muted)] hover:text-rose-500"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )
      })}

      {regionEdits.map(re => {
        const covPct = Math.round(re.maskCoverage * 1000) / 10
        const modeText = re.mode === 'inpaint' ? '重绘' : re.mode === 'annotate' ? '批注' : '重绘+批注'
        return (
          <div
            key={`region:${re.id}`}
            className="inline-flex max-w-[260px] items-center gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 py-1 pl-1 pr-2 text-xs text-[var(--at-ink)]"
          >
            <img
              src={re.annotatedPreviewUrl}
              alt="局部重绘预览"
              className="h-9 w-9 shrink-0 rounded-md object-cover"
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1 text-[11px] font-medium text-rose-600 dark:text-rose-300">
                <Paintbrush className="h-3 w-3 shrink-0" />
                <span>{modeText}</span>
              </div>
              <div className="truncate text-[10px] text-[var(--at-ink-muted)]">
                {re.maskCoverage > 0 ? `遮罩 ${covPct}%` : ''}
                {re.maskCoverage > 0 && re.bboxes.length > 0 ? ' · ' : ''}
                {re.bboxes.length > 0 ? `${re.bboxes.length} 处标注` : `${re.width}×${re.height}`}
              </div>
            </div>
            {onRemoveRegionEdit && (
              <button
                type="button"
                title="移除局部重绘"
                aria-label="移除局部重绘"
                onClick={() => onRemoveRegionEdit(re.id)}
                className="rounded p-0.5 text-[var(--at-ink-muted)] hover:text-rose-500"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>
        )
      })}

      {attachments.map((att, i) => {
        const isImage = att.mime.startsWith('image/')
        const isVideo = att.mime.startsWith('video/')
        return isImage ? (
          <div
            key={`${att.path}-${i}`}
            className="group relative h-14 w-14 overflow-hidden rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)]"
          >
            <img src={api.mediaUrl(att.path)} alt={att.name} className="h-full w-full object-cover" />
            <button
              type="button"
              title="移除附件"
              onClick={() => onRemoveAttachment(i)}
              className="absolute right-0.5 top-0.5 rounded-full bg-black/75 p-0.5 text-white opacity-0 transition group-hover:opacity-100"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        ) : (
          <div
            key={`${att.path}-${i}`}
            className="inline-flex max-w-[200px] items-center gap-1.5 rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-1.5 text-xs text-[var(--at-ink)]"
          >
            {isVideo ? (
              <Film className="h-3.5 w-3.5 shrink-0 text-[var(--at-accent)]" />
            ) : (
              <Music className="h-3.5 w-3.5 shrink-0 text-[var(--at-accent)]" />
            )}
            <span className="truncate">{att.name}</span>
            <button
              type="button"
              title="移除附件"
              onClick={() => onRemoveAttachment(i)}
              className="rounded p-0.5 text-[var(--at-ink-muted)] hover:text-rose-500"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )
      })}
    </div>
  )
}
