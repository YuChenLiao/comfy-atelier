import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Loader2, MessageSquarePlus, Paintbrush, RefreshCw, SlidersHorizontal, Star, UserPlus, X } from 'lucide-react'
import type { AssetItemDto, RunArtifact, RunStatusDto } from '@atelier/shared'
import { api } from '../../api/client.js'
import { CopyButton } from '../../components/index.js'
import { inferMediaKind } from './batch-grid.js'
import type { DirectRunDraft } from './DirectRunModal.js'
import { MaskEditorCanvas } from './MaskEditorCanvas.js'
import type { RegionEditDraft } from './mask-canvas-utils.js'
import { extractRunSummary } from './run-params.js'

interface ArtifactLightboxProps {
  artifact?: RunArtifact
  artifactIndex?: number
  run?: RunStatusDto
  asset?: AssetItemDto
  disabled?: boolean
  batchNav?: {
    index: number
    total: number
    onNavigate: (nextIndex: number) => void
  }
  onClose: () => void
  onStarToggle?: (promptId: string, starred: boolean) => void
  onRerun?: (artifact: RunArtifact, promptId: string) => void
  onDirectRun?: (draft: DirectRunDraft) => void
  onAddRunArtifactToChat?: (promptId: string, artifact: RunArtifact) => void
  onApplyRegionEdit?: (draft: RegionEditDraft, instruction?: string) => void
  onAssetFavoriteToggle?: (asset: AssetItemDto) => void
  onAssetRerun?: (asset: AssetItemDto) => void
  onAddAssetToChat?: (asset: AssetItemDto) => void
  onSaveAssetAsMaterial?: (asset: AssetItemDto) => void
  onSaveRunArtifactAsMaterial?: (promptId: string, artifact: RunArtifact) => Promise<{ ok: boolean; error?: string } | void> | void
}

export function ArtifactLightbox({
  artifact,
  artifactIndex,
  run,
  asset,
  disabled,
  batchNav,
  onClose,
  onStarToggle,
  onRerun,
  onDirectRun,
  onAddRunArtifactToChat,
  onApplyRegionEdit,
  onAssetFavoriteToggle,
  onAssetRerun,
  onAddAssetToChat,
  onSaveAssetAsMaterial,
  onSaveRunArtifactAsMaterial,
}: ArtifactLightboxProps) {
  const [editMode, setEditMode] = useState(false)
  const [savingMaterial, setSavingMaterial] = useState(false)
  const [materialError, setMaterialError] = useState('')
  const saveReqIdRef = useRef(0)

  const filePath = asset?.filePath ?? artifact?.path ?? ''
  const kind = asset?.kind ?? (artifact ? inferMediaKind(artifact) : 'image')
  const canRegionEdit = kind === 'image'
    && Boolean(onApplyRegionEdit)
    && Boolean(asset?.id || (run?.promptId && artifactIndex !== undefined && artifactIndex >= 0))

  useEffect(() => {
    setEditMode(false)
    setSavingMaterial(false)
    setMaterialError('')
    saveReqIdRef.current += 1
  }, [filePath])

  useEffect(() => () => {
    saveReqIdRef.current += 1
  }, [])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (e.key === 'Escape') {
        if (editMode) setEditMode(false)
        else onClose()
      } else if (!editMode && batchNav && batchNav.total > 1 && e.key === 'ArrowLeft') {
        e.preventDefault()
        batchNav.onNavigate((batchNav.index - 1 + batchNav.total) % batchNav.total)
      } else if (!editMode && batchNav && batchNav.total > 1 && e.key === 'ArrowRight') {
        e.preventDefault()
        batchNav.onNavigate((batchNav.index + 1) % batchNav.total)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose, batchNav, editMode])
  const width = asset?.width ?? artifact?.width ?? null
  const height = asset?.height ?? artifact?.height ?? null
  const workflowId = asset?.workflowId || run?.workflowId || ''
  const vars = asset?.vars ?? run?.vars ?? {}
  const starred = asset ? asset.favorite : Boolean(run?.starred)

  const summary = useMemo(() => extractRunSummary(vars), [vars])
  const positivePrompt = asset?.positivePrompt || summary.positivePrompt
  const negativePrompt = asset?.negativePrompt || summary.negativePrompt
  const seed = asset?.seed || (vars.seed !== undefined ? String(vars.seed) : '')

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={() => {
        if (!editMode) onClose()
      }}
    >
      {editMode && canRegionEdit && onApplyRegionEdit ? (
        <div onClick={e => e.stopPropagation()} className="flex w-full justify-center">
          <MaskEditorCanvas
            key={filePath}
            imageUrl={api.mediaUrl(filePath)}
            baseAssetId={asset?.id}
            basePromptId={!asset ? run?.promptId : undefined}
            baseArtifactIndex={!asset ? artifactIndex : undefined}
            onCancel={() => setEditMode(false)}
            onConfirm={(draft, instruction) => {
              onApplyRegionEdit(draft, instruction)
              setEditMode(false)
            }}
          />
        </div>
      ) : (
      <div
        className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-[var(--at-border-strong)] bg-[var(--at-surface)] text-[var(--at-ink)] shadow-2xl md:flex-row"
        onClick={e => e.stopPropagation()}
      >
        {/* 左侧媒体预览 */}
        <div className="relative flex flex-1 items-center justify-center bg-neutral-100 p-4 dark:bg-[#090a0d]">
          {batchNav && batchNav.total > 1 && (
            <>
              <button
                type="button"
                aria-label="上一张"
                onClick={() => batchNav.onNavigate((batchNav.index - 1 + batchNav.total) % batchNav.total)}
                className="absolute left-3 top-1/2 z-10 -translate-y-1/2 rounded-full bg-black/55 p-2 text-white backdrop-blur transition hover:bg-black/80"
              >
                <ChevronLeft className="h-5 w-5" />
              </button>
              <button
                type="button"
                aria-label="下一张"
                onClick={() => batchNav.onNavigate((batchNav.index + 1) % batchNav.total)}
                className="absolute right-3 top-1/2 z-10 -translate-y-1/2 rounded-full bg-black/55 p-2 text-white backdrop-blur transition hover:bg-black/80"
              >
                <ChevronRight className="h-5 w-5" />
              </button>
            </>
          )}
          {kind === 'video' ? (
            <video
              src={api.mediaUrl(filePath)}
              controls
              playsInline
              className="max-h-[78vh] max-w-full rounded-lg"
            />
          ) : kind === 'audio' ? (
            <div className="flex flex-col items-center gap-3 p-6">
              <div className="text-sm font-medium text-[var(--at-ink)]">{asset?.fileName || filePath}</div>
              <audio src={api.mediaUrl(filePath)} controls className="w-72" />
            </div>
          ) : (
            <img
              src={api.mediaUrl(filePath)}
              alt={asset?.fileName || filePath}
              className="max-h-[78vh] max-w-full rounded-lg object-contain"
            />
          )}
        </div>

        {/* 右侧参数抽屉 */}
        <div className="flex w-full shrink-0 flex-col border-t border-[var(--at-border)] p-4 md:w-80 md:border-l md:border-t-0">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-[var(--at-ink)]">作品详情</h3>
              {batchNav && batchNav.total > 1 && (
                <span className="rounded-full border border-[var(--at-border)] bg-[var(--at-elevated)] px-2 py-0.5 font-mono text-[10px] text-[var(--at-ink-secondary)]">
                  {batchNav.index + 1} / {batchNav.total}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1 text-[var(--at-ink-muted)] hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 space-y-3 overflow-y-auto pr-1 text-xs">
            <div>
              <div className="mb-1 text-[11px] text-[var(--at-ink-muted)]">工作流</div>
              <div className="rounded-lg bg-[var(--at-elevated)] px-2.5 py-1.5 font-mono text-[var(--at-ink)]">
                {workflowId || 'unknown'}
              </div>
            </div>

            {(width || height || seed) && (
              <div className="grid grid-cols-2 gap-2">
                {(width || height) && (
                  <div className="rounded-lg bg-[var(--at-elevated)] px-2.5 py-1.5">
                    <div className="text-[10px] text-[var(--at-ink-muted)]">分辨率</div>
                    <div className="text-[var(--at-ink)]">{width} × {height}</div>
                  </div>
                )}
                {seed && (
                  <div className="rounded-lg bg-[var(--at-elevated)] px-2.5 py-1.5">
                    <div className="text-[10px] text-[var(--at-ink-muted)]">Seed</div>
                    <div className="truncate font-mono text-[var(--at-ink)]">{seed}</div>
                  </div>
                )}
              </div>
            )}

            {summary.chips.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {summary.chips.map(chip => (
                  <span
                    key={`${chip.label}-${chip.value}`}
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border)] bg-[var(--at-elevated)] px-2 py-0.5 text-[10px]"
                  >
                    <span className="text-[var(--at-ink-muted)]">{chip.label}</span>
                    <span className="font-mono text-[var(--at-ink)]">{chip.value}</span>
                  </span>
                ))}
              </div>
            )}

            {positivePrompt && (
              <div>
                <div className="mb-1 flex items-center justify-between text-[11px] text-[var(--at-ink-muted)]">
                  <span>正向提示词</span>
                  <CopyButton
                    text={positivePrompt}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-[var(--at-ink-secondary)] hover:bg-[var(--at-hover)]"
                  />
                </div>
                <div className="whitespace-pre-wrap rounded-lg bg-[var(--at-elevated)] p-2.5 leading-relaxed text-[var(--at-ink)]">
                  {positivePrompt}
                </div>
              </div>
            )}

            {negativePrompt && (
              <div>
                <div className="mb-1 text-[11px] text-[var(--at-ink-muted)]">负向提示词</div>
                <div className="whitespace-pre-wrap rounded-lg bg-[var(--at-elevated)] p-2.5 leading-relaxed text-[var(--at-ink-secondary)]">
                  {negativePrompt}
                </div>
              </div>
            )}

            <div>
              <div className="mb-1 text-[11px] text-[var(--at-ink-muted)]">文件路径</div>
              <div className="break-all rounded-lg bg-[var(--at-elevated)] px-2.5 py-1.5 font-mono text-[10px] text-[var(--at-ink-secondary)]">
                {filePath}
              </div>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap gap-2 border-t border-[var(--at-border)] pt-3">
            {canRegionEdit && (
              <button
                type="button"
                onClick={() => setEditMode(true)}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-rose-500/35 bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-600 transition hover:bg-rose-500/20 dark:text-rose-300"
              >
                <Paintbrush className="h-3.5 w-3.5" />
                局部重绘 / 标注重绘区
              </button>
            )}
            {materialError && (
              <div role="alert" className="w-full rounded-lg border border-rose-500/35 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-700 dark:text-rose-200">
                {materialError}
              </div>
            )}
            {((asset && onSaveAssetAsMaterial) || (artifact && run && onSaveRunArtifactAsMaterial)) && (
              <button
                type="button"
                disabled={savingMaterial}
                onClick={() => {
                  if (asset && onSaveAssetAsMaterial) {
                    onSaveAssetAsMaterial(asset)
                    return
                  }
                  if (artifact && run && onSaveRunArtifactAsMaterial) {
                    const reqId = ++saveReqIdRef.current
                    setMaterialError('')
                    setSavingMaterial(true)
                    void Promise.resolve(onSaveRunArtifactAsMaterial(run.promptId, artifact))
                      .then(res => {
                        if (reqId !== saveReqIdRef.current) return
                        if (res && !res.ok && res.error) setMaterialError(res.error)
                      })
                      .catch(err => {
                        if (reqId !== saveReqIdRef.current) return
                        setMaterialError(err instanceof Error ? err.message : String(err))
                      })
                      .finally(() => {
                        if (reqId === saveReqIdRef.current) setSavingMaterial(false)
                      })
                  }
                }}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-700 transition hover:bg-emerald-500/20 disabled:opacity-50 dark:text-emerald-300"
              >
                {savingMaterial ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UserPlus className="h-3.5 w-3.5" />}
                存为 OC / 素材
              </button>
            )}
            {((asset && onAddAssetToChat) || (artifact && run && onAddRunArtifactToChat)) && (
              <button
                type="button"
                onClick={() => {
                  if (asset && onAddAssetToChat) onAddAssetToChat(asset)
                  else if (artifact && run && onAddRunArtifactToChat) onAddRunArtifactToChat(run.promptId, artifact)
                  onClose()
                }}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] px-3 py-2 text-xs font-medium text-[var(--at-accent)] transition hover:opacity-90"
              >
                <MessageSquarePlus className="h-3.5 w-3.5" />
                加入对话（引用参数）
              </button>
            )}
            {workflowId && onDirectRun && (
              <button
                type="button"
                disabled={disabled}
                onClick={() => {
                  if (disabled) return
                  onDirectRun({
                    workflowId,
                    initialVars: vars,
                    sourcePromptId: run?.promptId,
                    sourceAssetId: asset?.id,
                  })
                  onClose()
                }}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-3 py-2 text-xs font-medium text-[var(--at-ink)] transition hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                微调参数直出（0 Token）
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                if (asset && onAssetFavoriteToggle) onAssetFavoriteToggle(asset)
                else if (run && onStarToggle) onStarToggle(run.promptId, !run.starred)
              }}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition ${
                starred
                  ? 'border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] text-[var(--at-accent)]'
                  : 'border-[var(--at-border-strong)] bg-[var(--at-elevated)] text-[var(--at-ink)] hover:bg-[var(--at-hover)]'
              }`}
            >
              <Star className={`h-3.5 w-3.5 ${starred ? 'fill-current' : ''}`} />
              {starred ? '已收藏' : '星标收藏'}
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                if (disabled) return
                if (asset && onAssetRerun) {
                  onAssetRerun(asset)
                  onClose()
                } else if (artifact && run && onRerun) {
                  onRerun(artifact, run.promptId)
                  onClose()
                }
              }}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-[var(--at-accent)] px-3 py-2 text-xs font-semibold text-[var(--at-accent-fg)] transition hover:bg-[var(--at-accent-hover)] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              换种重跑
            </button>
          </div>
        </div>
      </div>
      )}
    </div>
  )
}
