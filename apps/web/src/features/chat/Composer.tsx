import { forwardRef, useImperativeHandle, useRef, useState } from 'react'
import { ArrowUp, Paperclip, Square, Upload } from 'lucide-react'
import type { AssetItemDto, LlmProviderId, LlmThinkingLevel, ModelInfo, PromptSkillDto, RegionEditInput } from '@atelier/shared'
import { api } from '../../api/client.js'
import { materialRefKey } from '../materials/index.js'
import type { MaterialRefSelection } from '../materials/index.js'
import { detectSlashSkillTrigger, filterSlashSkills, SlashSkillMenu } from '../prompts/index.js'
import type { SlashTriggerMatch } from '../prompts/index.js'
import type { RegionEditDraft } from '../runs/index.js'
import { ComposerRefChips } from './ComposerRefChips.js'
import type { AttachedMediaItem } from './ComposerRefChips.js'

export type AttachedMedia = AttachedMediaItem
/** @deprecated Alias kept for backward compatibility */
export type AttachedImage = AttachedMedia

export interface MaterialRefPayload {
  ref: string
  kind?: 'entry' | 'collection'
  slot?: string
}

export interface AddAssetRefsResult {
  added: number
  skippedDuplicate: number
  skippedLimit: number
}

export interface ComposerHandle {
  addFiles: (files: FileList | File[] | null) => Promise<void>
  addAssetRef: (asset: AssetItemDto) => void
  addAssetRefs: (assets: AssetItemDto[]) => AddAssetRefsResult
  addMaterialRef: (mat: MaterialRefSelection) => void
  addRegionEdit: (draft: RegionEditDraft) => boolean
  insertText: (snippet: string) => void
}

interface ComposerProps {
  disabled?: boolean
  isStreaming: boolean
  onSend: (
    text: string,
    attachments: AttachedMedia[],
    assetIds?: string[],
    materialRefs?: MaterialRefPayload[],
    regionEdits?: RegionEditInput[],
  ) => Promise<boolean> | boolean | void
  onStop: () => void
  model?: string
  models?: ModelInfo[]
  provider?: LlmProviderId
  thinkingLevel?: LlmThinkingLevel
  onModelSelect?: (modelId: string, provider?: LlmProviderId) => void
  onThinkingLevelChange?: (level: LlmThinkingLevel) => void
  slashSkills?: PromptSkillDto[]
}

const MEDIA_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|avif|mp4|webm|mov|wav|mp3|flac|ogg)$/i

function isSupportedMediaFile(file: File): boolean {
  return (
    file.type.startsWith('image/')
    || file.type.startsWith('video/')
    || file.type.startsWith('audio/')
    || MEDIA_EXT_RE.test(file.name)
  )
}

export const Composer = forwardRef<ComposerHandle, ComposerProps>(function Composer(
  {
    disabled,
    isStreaming,
    onSend,
    onStop,
    model,
    models = [],
    provider,
    thinkingLevel,
    onModelSelect,
    onThinkingLevelChange,
    slashSkills = [],
  },
  ref,
) {
  const [text, setText] = useState('')
  const [attachments, setAttachments] = useState<AttachedMedia[]>([])
  const [assetRefs, setAssetRefs] = useState<AssetItemDto[]>([])
  const assetRefsRef = useRef<AssetItemDto[]>([])

  const updateAssetRefs = (updater: (prev: AssetItemDto[]) => AssetItemDto[]): void => {
    const next = updater(assetRefsRef.current)
    assetRefsRef.current = next
    setAssetRefs(next)
  }
  const [materialRefs, setMaterialRefs] = useState<MaterialRefSelection[]>([])
  const [regionEdits, setRegionEdits] = useState<RegionEditDraft[]>([])
  const regionEditsRef = useRef<RegionEditDraft[]>([])

  const updateRegionEdits = (updater: (prev: RegionEditDraft[]) => RegionEditDraft[]): void => {
    const next = updater(regionEditsRef.current)
    regionEditsRef.current = next
    setRegionEdits(next)
  }
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState('')
  const [isDragOver, setIsDragOver] = useState(false)
  const [slashMatch, setSlashMatch] = useState<SlashTriggerMatch | null>(null)
  const [slashIndex, setSlashIndex] = useState(0)
  const fileRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const slashCandidates = slashMatch && slashSkills.length > 0
    ? filterSlashSkills(slashSkills, slashMatch.query)
    : []

  const applySlashSkill = (skill: PromptSkillDto): void => {
    if (!slashMatch) return
    const nextText = `${text.slice(0, slashMatch.start)}/${skill.id} ${text.slice(slashMatch.end)}`
    setText(nextText)
    setSlashMatch(null)
    setSlashIndex(0)
    const caret = slashMatch.start + skill.id.length + 2
    requestAnimationFrame(() => {
      textareaRef.current?.focus()
      textareaRef.current?.setSelectionRange(caret, caret)
    })
  }

  const handleFiles = async (files: FileList | File[] | null): Promise<void> => {
    if (!files || files.length === 0) return
    const list = Array.from(files).filter(isSupportedMediaFile)
    if (list.length === 0) {
      setUploadError('仅支持图片、视频（MP4/WebM）或音频（WAV/MP3/FLAC/OGG）附件')
      return
    }
    setUploading(true)
    setUploadError('')
    try {
      for (const file of list) {
        const uploaded = await api.uploadMedia(file)
        setAttachments(prev => [
          ...prev,
          { uploadId: uploaded.id, path: uploaded.path, name: uploaded.name, mime: uploaded.mime },
        ])
      }
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : '附件上传失败')
    } finally {
      setUploading(false)
    }
  }

  const addAssetRefsBatch = (assets: AssetItemDto[]): AddAssetRefsResult => {
    const current = assetRefsRef.current
    const existingIds = new Set(current.map(item => item.id))
    const nextList = [...current]
    let added = 0
    let skippedDuplicate = 0
    let skippedLimit = 0

    for (const asset of assets) {
      if (existingIds.has(asset.id)) {
        skippedDuplicate += 1
        continue
      }
      if (nextList.length >= 8) {
        skippedLimit += 1
        continue
      }
      existingIds.add(asset.id)
      nextList.push(asset)
      added += 1
    }

    if (added > 0) {
      updateAssetRefs(() => nextList)
      setUploadError(skippedLimit > 0 ? `单次最多引用 8 个资产，已跳过 ${skippedLimit} 个` : '')
      requestAnimationFrame(() => textareaRef.current?.focus())
    } else if (skippedLimit > 0) {
      setUploadError('单次最多引用 8 个资产')
    }

    return { added, skippedDuplicate, skippedLimit }
  }

  useImperativeHandle(ref, () => ({
    addFiles: handleFiles,
    addAssetRef: (asset: AssetItemDto) => {
      addAssetRefsBatch([asset])
    },
    addAssetRefs: addAssetRefsBatch,
    addMaterialRef: (mat: MaterialRefSelection) => {
      const targetKey = materialRefKey(mat)
      setMaterialRefs(prev => {
        if (prev.some(item => materialRefKey(item) === targetKey)) return prev
        if (prev.length >= 8) {
          setUploadError('单次最多引用 8 个素材')
          return prev
        }
        return [...prev, mat]
      })
    },
    addRegionEdit: (draft: RegionEditDraft): boolean => {
      if (regionEditsRef.current.length >= 4) {
        setUploadError('单次最多附加 4 处局部重绘区域')
        return false
      }
      updateRegionEdits(prev => [...prev, draft])
      setUploadError('')
      requestAnimationFrame(() => textareaRef.current?.focus())
      return true
    },
    insertText: (snippet: string) => {
      const clean = snippet.trim()
      if (!clean) return
      setText(prev => {
        if (!prev.trim()) return snippet
        return prev.includes(clean) ? prev : `${snippet}\n${prev}`
      })
      requestAnimationFrame(() => {
        const el = textareaRef.current
        if (!el) return
        el.focus()
        const end = el.value.length
        el.setSelectionRange(end, end)
      })
    },
  }))

  const hasAnyContent = Boolean(
    text.trim() || attachments.length > 0 || assetRefs.length > 0 || materialRefs.length > 0 || regionEdits.length > 0,
  )

  const submit = (): void => {
    const trimmed = text.trim()
    if (!hasAnyContent || isStreaming || disabled) return
    const draftText = text
    const draftAttachments = attachments
    const draftAssetRefs = assetRefsRef.current
    const draftMaterialRefs = materialRefs
    const draftRegionEdits = regionEditsRef.current
    setText('')
    setAttachments([])
    updateAssetRefs(() => [])
    setMaterialRefs([])
    updateRegionEdits(() => [])
    setUploadError('')

    const assetIds = draftAssetRefs.map(a => a.id)
    const matPayloads: MaterialRefPayload[] = draftMaterialRefs.map(m => ({
      ref: m.ref,
      kind: m.kind,
      ...(m.slot ? { slot: m.slot } : {}),
    }))
    const regionPayloads: RegionEditInput[] = draftRegionEdits.map(r => ({
      ...(r.baseAssetId ? { baseAssetId: r.baseAssetId } : {}),
      ...(r.basePromptId ? { basePromptId: r.basePromptId } : {}),
      ...(r.baseArtifactIndex !== undefined ? { baseArtifactIndex: r.baseArtifactIndex } : {}),
      ...(r.baseUploadId ? { baseUploadId: r.baseUploadId } : {}),
      ...(r.maskUploadId ? { maskUploadId: r.maskUploadId } : {}),
      annotatedUploadId: r.annotatedUploadId,
      mode: r.mode,
      maskCoverage: r.maskCoverage,
      bboxes: r.bboxes,
    }))

    const sendPromise = regionPayloads.length > 0
      ? onSend(
          trimmed,
          draftAttachments,
          assetIds.length > 0 ? assetIds : undefined,
          matPayloads.length > 0 ? matPayloads : undefined,
          regionPayloads,
        )
      : matPayloads.length > 0
        ? onSend(trimmed, draftAttachments, assetIds.length > 0 ? assetIds : undefined, matPayloads)
        : assetIds.length > 0
          ? onSend(trimmed, draftAttachments, assetIds)
          : onSend(trimmed, draftAttachments)

    void Promise.resolve(sendPromise).then(accepted => {
      if (accepted === false) {
        setText(prev => (prev === '' ? draftText : prev))
        setAttachments(prev => (prev.length === 0 ? draftAttachments : prev))
        updateAssetRefs(prev => (prev.length === 0 ? draftAssetRefs : prev))
        setMaterialRefs(prev => (prev.length === 0 ? draftMaterialRefs : prev))
        updateRegionEdits(prev => (prev.length === 0 ? draftRegionEdits : prev))
      }
    })
  }

  const showModelSelector = Boolean(model && onModelSelect)
  const showThinkingSelector = Boolean(thinkingLevel && onThinkingLevelChange)
  const isGeminiProvider = provider === 'gemini'
  const effectiveThinkingValue: LlmThinkingLevel = !isGeminiProvider && thinkingLevel === 'medium'
    ? 'high'
    : (thinkingLevel ?? 'auto')

  return (
    <div className="border-t border-[var(--at-border)] bg-[var(--at-canvas)]/95 px-4 py-3 backdrop-blur">
      <div
        onDragOver={e => {
          if (e.dataTransfer.types.includes('Files')) {
            e.preventDefault()
            setIsDragOver(true)
          }
        }}
        onDragLeave={() => setIsDragOver(false)}
        onDrop={e => {
          if (e.dataTransfer.files.length > 0) {
            e.preventDefault()
            e.stopPropagation()
            setIsDragOver(false)
            void handleFiles(e.dataTransfer.files)
          }
        }}
        className={`relative mx-auto max-w-3xl rounded-2xl border p-2.5 shadow-sm transition ${
          isDragOver
            ? 'border-dashed border-[var(--at-accent)] bg-[var(--at-accent-soft)]'
            : 'border-[var(--at-border-strong)] bg-[var(--at-surface)] focus-within:border-[var(--at-accent)]'
        }`}
      >
        {isDragOver && (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-2xl bg-[var(--at-canvas)]/80 backdrop-blur-[1px]">
            <div className="inline-flex items-center gap-2 rounded-full border border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] px-3.5 py-1.5 text-xs font-medium text-[var(--at-accent)]">
              <Upload className="h-3.5 w-3.5" />
              松开鼠标添加附件
            </div>
          </div>
        )}

        {uploadError && (
          <div className="mb-1.5 rounded-lg border border-rose-500/25 bg-rose-500/10 px-2.5 py-1 text-[11px] text-rose-600 dark:text-rose-300">
            {uploadError}
          </div>
        )}

        <ComposerRefChips
          assetRefs={assetRefs}
          materialRefs={materialRefs}
          regionEdits={regionEdits}
          attachments={attachments}
          onRemoveAssetRef={id => updateAssetRefs(prev => prev.filter(a => a.id !== id))}
          onRemoveMaterialRef={key => setMaterialRefs(prev => prev.filter(m => materialRefKey(m) !== key))}
          onRemoveRegionEdit={id => updateRegionEdits(prev => prev.filter(r => r.id !== id))}
          onRemoveAttachment={idx => setAttachments(prev => prev.filter((_, i) => i !== idx))}
        />

        {slashCandidates.length > 0 && (
          <SlashSkillMenu
            skills={slashCandidates}
            activeIndex={Math.min(slashIndex, slashCandidates.length - 1)}
            onSelect={applySlashSkill}
            onHoverIndex={setSlashIndex}
          />
        )}

        <textarea
          ref={textareaRef}
          rows={2}
          value={text}
          onChange={e => {
            const val = e.target.value
            setText(val)
            const trigger = detectSlashSkillTrigger(val, e.target.selectionStart ?? val.length)
            setSlashMatch(trigger)
            setSlashIndex(0)
          }}
          onPaste={e => {
            if (e.clipboardData.files.length > 0) void handleFiles(e.clipboardData.files)
          }}
          onKeyDown={e => {
            if (slashCandidates.length > 0) {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setSlashIndex(prev => (prev + 1) % slashCandidates.length)
                return
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault()
                setSlashIndex(prev => (prev - 1 + slashCandidates.length) % slashCandidates.length)
                return
              }
              if (e.key === 'Enter' || e.key === 'Tab') {
                e.preventDefault()
                const picked = slashCandidates[Math.min(slashIndex, slashCandidates.length - 1)]
                if (picked) applySlashSkill(picked)
                return
              }
              if (e.key === 'Escape') {
                e.preventDefault()
                setSlashMatch(null)
                return
              }
            }
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              setSlashMatch(null)
              submit()
            }
          }}
          placeholder="描述你想创作的内容，或直接拖入 / 粘贴图片、视频、音频附件… (Enter 发送，Shift+Enter 换行)"
          className="w-full resize-none bg-transparent px-1.5 text-sm text-[var(--at-ink)] placeholder:text-[var(--at-ink-muted)] outline-none"
        />

        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--at-border)] px-1 pt-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <input
              ref={fileRef}
              type="file"
              accept="image/*,video/*,audio/*"
              multiple
              className="hidden"
              onChange={e => {
                void handleFiles(e.target.files)
                e.target.value = ''
              }}
            />
            <button
              type="button"
              aria-label="添加附件"
              onClick={() => fileRef.current?.click()}
              disabled={uploading}
              title="添加附件（支持图片、视频、音频，也可直接拖入对话框）"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] text-[var(--at-ink-secondary)] transition hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)] disabled:opacity-45"
            >
              <Paperclip className={`h-4 w-4 ${uploading ? 'animate-pulse' : ''}`} />
            </button>

            {showModelSelector && (
              <select
                aria-label="模型选择"
                value={model}
                disabled={disabled}
                onChange={e => {
                  const selectedId = e.target.value
                  const matched = models.find(m => m.id === selectedId)
                  onModelSelect!(selectedId, matched?.provider)
                }}
                className="max-w-[220px] rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] px-2.5 py-1.5 text-xs text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                {models.length === 0 ? (
                  <option value={model}>{model}</option>
                ) : (
                  <>
                    {!models.some(m => m.id === model) && <option value={model}>{model}</option>}
                    {models.map(m => (
                      <option key={`${m.provider}:${m.id}`} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </>
                )}
              </select>
            )}

            {showThinkingSelector && (
              <select
                aria-label="思考等级"
                value={effectiveThinkingValue}
                disabled={disabled}
                onChange={e => onThinkingLevelChange!(e.target.value as LlmThinkingLevel)}
                title={isGeminiProvider ? 'Gemini 4 思考深度（thinkingLevel）' : 'DeepSeek 4 思考模式与深度（thinking / reasoning_effort）'}
                className="rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] px-2 py-1.5 text-xs text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <option value="auto">思考：默认</option>
                <option value="off">思考：关闭</option>
                <option value="low">思考：低</option>
                {isGeminiProvider && <option value="medium">思考：中</option>}
                <option value="high">思考：高</option>
                <option value="max">思考：极高</option>
              </select>
            )}
          </div>

          {isStreaming ? (
            <button
              type="button"
              onClick={onStop}
              className="inline-flex items-center gap-1 rounded-lg bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-600 ring-1 ring-rose-500/35 transition hover:bg-rose-500/25 dark:text-rose-200"
            >
              <Square className="h-3 w-3 fill-current" />
              停止
            </button>
          ) : (
            <button
              type="button"
              aria-label="发送"
              onClick={submit}
              disabled={disabled || !hasAnyContent}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--at-accent)] text-[var(--at-accent-fg)] shadow-xs transition hover:bg-[var(--at-accent-hover)] disabled:cursor-not-allowed disabled:opacity-35"
            >
              <ArrowUp className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>
    </div>
  )
})
