import { forwardRef, useImperativeHandle, useRef, useState } from 'react'
import { Upload } from 'lucide-react'
import type { ApprovalMode, AssetItemDto, ContextBreakdownDto, LlmProviderId, LlmThinkingLevel, ModelInfo, PromptSkillDto, RegionEditInput } from '@atelier/shared'
import { api } from '../../api/client.js'
import { materialRefKey } from '../materials/index.js'
import type { MaterialRefSelection } from '../materials/index.js'
import { SlashSkillMenu } from '../prompts/index.js'
import type { RegionEditDraft } from '../runs/index.js'
import { ComposerRefChips } from './ComposerRefChips.js'
import type { AttachedMediaItem } from './ComposerRefChips.js'
import { ComposerToolbar } from './ComposerToolbar.js'
import type { ComposerContextInfo } from './ComposerToolbar.js'
import { MentionMenu } from './MentionMenu.js'
import { QueuedFollowupTray } from './QueuedFollowupTray.js'
import { useComposerAutocomplete } from './useComposerAutocomplete.js'
import { buildQueuedDraftInput } from './useQueuedFollowup.js'
import type { MaterialRefPayload, QueuedDraftInput, QueuedMessageDraft, QueuePauseReason } from './useQueuedFollowup.js'

export type AttachedMedia = AttachedMediaItem
/** @deprecated Alias kept for backward compatibility */
export type AttachedImage = AttachedMedia
export type { MaterialRefPayload }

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
  approvalMode?: ApprovalMode
  onModelSelect?: (modelId: string, provider?: LlmProviderId) => void
  onThinkingLevelChange?: (level: LlmThinkingLevel) => void
  onApprovalModeChange?: (mode: ApprovalMode) => void
  contextInfo?: ComposerContextInfo
  contextBreakdown?: ContextBreakdownDto
  compacting?: boolean
  autoCompactSuggestion?: {
    tokens: number
    threshold: number
    onCompact: () => void
    onDismiss: () => void
  } | null
  onCompactContext?: () => void
  slashSkills?: PromptSkillDto[]
  queuedItems?: QueuedMessageDraft[]
  queuePaused?: boolean
  queuePauseReason?: QueuePauseReason | null
  hasPendingInteraction?: boolean
  maxQueueSize?: number
  onEnqueue?: (draft: QueuedDraftInput) => boolean
  onSteerNow?: (draft: QueuedDraftInput) => boolean
  onRemoveQueued?: (id: string) => void
  onPopQueuedForEdit?: (id: string) => QueuedMessageDraft | null
  onSendQueuedNow?: (id: string) => void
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
    approvalMode,
    onModelSelect,
    onThinkingLevelChange,
    onApprovalModeChange,
    contextInfo,
    contextBreakdown,
    compacting,
    autoCompactSuggestion,
    onCompactContext,
    slashSkills = [],
    queuedItems = [],
    queuePaused = false,
    queuePauseReason = null,
    hasPendingInteraction = false,
    maxQueueSize = 5,
    onEnqueue,
    onSteerNow,
    onRemoveQueued,
    onPopQueuedForEdit,
    onSendQueuedNow,
  },
  ref,
) {
  const [text, setText] = useState('')
  const [attachments, setAttachments] = useState<AttachedMedia[]>([])
  const [assetRefs, setAssetRefs] = useState<AssetItemDto[]>([])
  const assetRefsRef = useRef<AssetItemDto[]>([])
  const updateAssetRefs = (updater: (prev: AssetItemDto[]) => AssetItemDto[]): void => {
    const next = updater(assetRefsRef.current); assetRefsRef.current = next; setAssetRefs(next)
  }
  const [materialRefs, setMaterialRefs] = useState<MaterialRefSelection[]>([])
  const materialRefsRef = useRef<MaterialRefSelection[]>([])
  const updateMaterialRefs = (updater: (prev: MaterialRefSelection[]) => MaterialRefSelection[]): void => {
    const next = updater(materialRefsRef.current); materialRefsRef.current = next; setMaterialRefs(next)
  }
  const [regionEdits, setRegionEdits] = useState<RegionEditDraft[]>([])
  const regionEditsRef = useRef<RegionEditDraft[]>([])
  const updateRegionEdits = (updater: (prev: RegionEditDraft[]) => RegionEditDraft[]): void => {
    const next = updater(regionEditsRef.current); regionEditsRef.current = next; setRegionEdits(next)
  }
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState('')
  const [isDragOver, setIsDragOver] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const composingRef = useRef(false)

  const handleFiles = async (files: FileList | File[] | null): Promise<void> => {
    if (!files || files.length === 0) return
    const list = Array.from(files).filter(isSupportedMediaFile)
    if (list.length === 0) { setUploadError('仅支持图片、视频（MP4/WebM）或音频（WAV/MP3/FLAC/OGG）附件'); return }
    setUploading(true); setUploadError('')
    try {
      for (const file of list) {
        const uploaded = await api.uploadMedia(file)
        setAttachments(prev => [...prev, { uploadId: uploaded.id, path: uploaded.path, name: uploaded.name, mime: uploaded.mime }])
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
      if (existingIds.has(asset.id)) { skippedDuplicate += 1; continue }
      if (nextList.length >= 8) { skippedLimit += 1; continue }
      existingIds.add(asset.id); nextList.push(asset); added += 1
    }

    if (added > 0) {
      updateAssetRefs(() => nextList)
      setUploadError(skippedLimit > 0 ? `单次最多引用 8 个资产，已跳过 ${skippedLimit} 个` : '')
      requestAnimationFrame(() => textareaRef.current?.focus())
    } else if (skippedLimit > 0) setUploadError('单次最多引用 8 个资产')
    return { added, skippedDuplicate, skippedLimit }
  }

  const addMaterialRefItem = (mat: MaterialRefSelection): 'added' | 'duplicate' | 'limit' => {
    const targetKey = materialRefKey(mat)
    const current = materialRefsRef.current
    if (current.some(item => materialRefKey(item) === targetKey)) return 'duplicate'
    if (current.length >= 8) {
      setUploadError('单次最多引用 8 个素材')
      return 'limit'
    }
    updateMaterialRefs(prev => [...prev, mat])
    setUploadError('')
    return 'added'
  }

  const autocomplete = useComposerAutocomplete({
    text,
    setText,
    textareaRef,
    slashSkills,
    onAddAsset: asset => {
      const res = addAssetRefsBatch([asset])
      if (res.added > 0) return 'added'
      return res.skippedLimit > 0 ? 'limit' : 'duplicate'
    },
    onAddMaterial: addMaterialRefItem,
  })

  useImperativeHandle(ref, () => ({
    addFiles: handleFiles,
    addAssetRef: (asset: AssetItemDto) => {
      addAssetRefsBatch([asset])
    },
    addAssetRefs: addAssetRefsBatch,
    addMaterialRef: addMaterialRefItem,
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

  const buildDraftInput = (): QueuedDraftInput => buildQueuedDraftInput({
    text, attachments, assetRefs: assetRefsRef.current, materialRefs: materialRefsRef.current, regionEdits: regionEditsRef.current,
  })

  const clearDraft = (): void => {
    setText(''); setAttachments([]); updateAssetRefs(() => []); updateMaterialRefs(() => []); updateRegionEdits(() => []); setUploadError('')
  }

  const handleQueueAction = (handler?: (draft: QueuedDraftInput) => boolean): void => {
    if (!hasAnyContent || !handler) return
    const draft = buildDraftInput()
    if (!handler(draft)) {
      setUploadError(`待发送队列已满（最多 ${maxQueueSize} 条），请先清理或等待发送`)
      return
    }
    clearDraft()
  }

  const handlePopForEdit = (id: string): void => {
    const popped = onPopQueuedForEdit?.(id)
    if (!popped) return
    setText(prev => (popped.text && prev.trim() ? `${popped.text}\n${prev}` : (popped.text || prev)))
    if (popped.attachments.length > 0) {
      setAttachments(prev => {
        const seen = new Set(prev.map(a => a.uploadId))
        return [...popped.attachments.filter(a => !seen.has(a.uploadId)), ...prev]
      })
    }
    const warnings: string[] = []
    if (popped.assetRefs?.length) {
      const res = addAssetRefsBatch(popped.assetRefs)
      if (res.skippedLimit > 0) warnings.push(`单次最多引用 8 个资产，已跳过 ${res.skippedLimit} 个`)
    }
    if (popped.materialRefs?.length) {
      let skippedMat = 0
      for (const m of popped.materialRefs) {
        if (addMaterialRefItem(m) === 'limit') skippedMat += 1
      }
      if (skippedMat > 0) warnings.push('单次最多引用 8 个素材')
    }
    if (popped.regionEdits?.length) {
      const seen = new Set(regionEditsRef.current.map(r => r.id))
      const merged = [...popped.regionEdits.filter(r => !seen.has(r.id)), ...regionEditsRef.current]
      if (merged.length > 4) warnings.push('单次最多附加 4 处局部重绘区域，已截断超出部分')
      updateRegionEdits(() => merged.slice(0, 4))
    }
    if (warnings.length > 0) setUploadError(warnings.join('；'))
    requestAnimationFrame(() => textareaRef.current?.focus())
  }

  const submit = (): void => {
    if (!hasAnyContent || isStreaming || disabled) return
    const draftText = text
    const draft = buildDraftInput()
    clearDraft()
    const sendPromise = draft.regionPayloads?.length
      ? onSend(draft.text, draft.attachments, draft.assetIds, draft.materialPayloads, draft.regionPayloads)
      : draft.materialPayloads?.length
        ? onSend(draft.text, draft.attachments, draft.assetIds, draft.materialPayloads)
        : draft.assetIds?.length
          ? onSend(draft.text, draft.attachments, draft.assetIds)
          : onSend(draft.text, draft.attachments)
    void Promise.resolve(sendPromise).then(accepted => {
      if (accepted === false) {
        setText(prev => (prev === '' ? draftText : prev))
        setAttachments(prev => (prev.length === 0 ? draft.attachments : prev))
        updateAssetRefs(prev => (prev.length === 0 ? (draft.assetRefs ?? []) : prev))
        updateMaterialRefs(prev => (prev.length === 0 ? (draft.materialRefs ?? []) : prev))
        updateRegionEdits(prev => (prev.length === 0 ? (draft.regionEdits ?? []) : prev))
      }
    })
  }

  return (
    <div className="border-t border-[var(--at-border)] bg-[var(--at-canvas)]/95 px-4 py-3 backdrop-blur">
      {autoCompactSuggestion && (
        <div role="status" className="mx-auto mb-2 flex max-w-3xl flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-800 dark:text-amber-200">
          <span>当前上下文已达 {(autoCompactSuggestion.tokens / 1000).toFixed(1)}k tokens（阈值 {Math.round(autoCompactSuggestion.threshold / 1000)}k），建议压缩早期对话以释放窗口并保持缓存命中。</span>
          <div className="flex items-center gap-1.5">
            <button type="button" disabled={compacting || disabled} onClick={autoCompactSuggestion.onCompact} className="rounded-md bg-amber-600 px-2.5 py-1 text-[11px] font-medium text-white transition hover:bg-amber-700 disabled:opacity-45 dark:bg-amber-500 dark:text-neutral-950">一键压缩</button>
            <button type="button" onClick={autoCompactSuggestion.onDismiss} className="rounded-md border border-amber-500/35 px-2 py-1 text-[11px] transition hover:bg-amber-500/15">暂不提醒</button>
          </div>
        </div>
      )}
      <QueuedFollowupTray
        items={queuedItems}
        maxQueueSize={maxQueueSize}
        isStreaming={isStreaming}
        isPaused={queuePaused}
        pauseReason={queuePauseReason}
        hasPendingInteraction={hasPendingInteraction}
        disabled={disabled}
        onSendNow={onSendQueuedNow}
        onPopForEdit={onPopQueuedForEdit ? handlePopForEdit : undefined}
        onRemove={onRemoveQueued}
      />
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
          onRemoveMaterialRef={key => updateMaterialRefs(prev => prev.filter(m => materialRefKey(m) !== key))}
          onRemoveRegionEdit={id => updateRegionEdits(prev => prev.filter(r => r.id !== id))}
          onRemoveAttachment={idx => setAttachments(prev => prev.filter((_, i) => i !== idx))}
        />

        {autocomplete.mentionOpen && (
          <MentionMenu
            category={autocomplete.mentionCategory}
            candidates={autocomplete.mentionCandidates}
            activeIndex={autocomplete.mentionIndex}
            loading={autocomplete.mentionLoading}
            error={autocomplete.mentionError}
            onCategoryChange={autocomplete.setMentionCategory}
            onSelect={autocomplete.applyMentionCandidate}
            onHoverIndex={autocomplete.setMentionIndex}
          />
        )}

        {!autocomplete.mentionOpen && autocomplete.slashCandidates.length > 0 && (
          <SlashSkillMenu
            skills={autocomplete.slashCandidates}
            activeIndex={Math.min(autocomplete.slashIndex, autocomplete.slashCandidates.length - 1)}
            onSelect={autocomplete.applySlashSkill}
            onHoverIndex={autocomplete.setSlashIndex}
          />
        )}

        <textarea
          ref={textareaRef}
          rows={2}
          value={text}
          aria-expanded={autocomplete.mentionOpen || undefined}
          aria-controls={autocomplete.mentionOpen ? autocomplete.mentionListboxId : undefined}
          aria-activedescendant={autocomplete.mentionActiveDescendant}
          aria-autocomplete="list"
          onCompositionStart={() => { composingRef.current = true }}
          onCompositionEnd={e => {
            composingRef.current = false
            autocomplete.syncTriggers(e.currentTarget.value, e.currentTarget.selectionStart ?? e.currentTarget.value.length)
          }}
          onChange={e => {
            const val = e.target.value
            setText(val)
            autocomplete.syncTriggers(val, e.target.selectionStart ?? val.length)
          }}
          onClick={e => {
            autocomplete.syncTriggers(e.currentTarget.value, e.currentTarget.selectionStart ?? e.currentTarget.value.length)
          }}
          onKeyUp={e => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') {
              autocomplete.syncTriggers(e.currentTarget.value, e.currentTarget.selectionStart ?? e.currentTarget.value.length)
            }
          }}
          onBlur={() => autocomplete.closeAll()}
          onPaste={e => {
            if (e.clipboardData.files.length > 0) void handleFiles(e.clipboardData.files)
          }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing || e.keyCode === 229 || composingRef.current) return
            if (autocomplete.handleKeyDown(e)) return
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              autocomplete.closeAll()
              if (isStreaming && onEnqueue) handleQueueAction(onEnqueue)
              else submit()
            }
          }}
          placeholder={isStreaming && onEnqueue
            ? '当前正在回复，可继续输入并按 Enter 排队发送，或点击「中断并插话」…'
            : '描述你想创作的内容，输入 @ 提及资产/素材/工作流，/ 调用技能，或拖入/粘贴附件… (Enter 发送)'}
          className="w-full resize-none bg-transparent px-1.5 text-sm text-[var(--at-ink)] placeholder:text-[var(--at-ink-muted)] outline-none"
        />

        <ComposerToolbar
          fileRef={fileRef}
          uploading={uploading}
          disabled={disabled}
          isStreaming={isStreaming}
          hasAnyContent={hasAnyContent}
          model={model}
          models={models}
          provider={provider}
          thinkingLevel={thinkingLevel}
          approvalMode={approvalMode}
          contextInfo={contextInfo}
          contextBreakdown={contextBreakdown}
          compacting={compacting}
          onFilesSelected={files => void handleFiles(files)}
          onModelSelect={onModelSelect}
          onThinkingLevelChange={onThinkingLevelChange}
          onApprovalModeChange={onApprovalModeChange}
          onCompactContext={onCompactContext}
          onSubmit={submit}
          onEnqueue={onEnqueue ? () => handleQueueAction(onEnqueue) : undefined}
          onSteerNow={onSteerNow ? () => handleQueueAction(onSteerNow) : undefined}
          onStop={onStop}
        />
      </div>
    </div>
  )
})
