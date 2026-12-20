import { forwardRef, useImperativeHandle, useRef, useState } from 'react'
import { ArrowUp, Film, Music, Paperclip, Sparkles, Square, Upload, X } from 'lucide-react'
import type { AssetItemDto, LlmProviderId, ModelInfo } from '@atelier/shared'
import { api } from '../../api/client.js'

export interface AttachedMedia {
  uploadId: string
  path: string
  name: string
  mime: string
}

/** @deprecated Alias kept for backward compatibility */
export type AttachedImage = AttachedMedia

export interface ComposerHandle {
  addFiles: (files: FileList | File[] | null) => Promise<void>
  addAssetRef: (asset: AssetItemDto) => void
}

interface ComposerProps {
  disabled?: boolean
  isStreaming: boolean
  onSend: (text: string, attachments: AttachedMedia[], assetIds?: string[]) => Promise<boolean> | boolean | void
  onStop: () => void
  model?: string
  models?: ModelInfo[]
  onModelSelect?: (modelId: string, provider?: LlmProviderId) => void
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
    onModelSelect,
  },
  ref,
) {
  const [text, setText] = useState('')
  const [attachments, setAttachments] = useState<AttachedMedia[]>([])
  const [assetRefs, setAssetRefs] = useState<AssetItemDto[]>([])
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState('')
  const [isDragOver, setIsDragOver] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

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

  useImperativeHandle(ref, () => ({
    addFiles: handleFiles,
    addAssetRef: (asset: AssetItemDto) => {
      setAssetRefs(prev => {
        if (prev.some(item => item.id === asset.id)) return prev
        if (prev.length >= 8) {
          setUploadError('单次最多引用 8 个资产')
          return prev
        }
        return [...prev, asset]
      })
    },
  }))

  const submit = (): void => {
    const trimmed = text.trim()
    if ((!trimmed && attachments.length === 0 && assetRefs.length === 0) || isStreaming || disabled) return
    const draftText = text
    const draftAttachments = attachments
    const draftAssetRefs = assetRefs
    setText('')
    setAttachments([])
    setAssetRefs([])
    setUploadError('')
    const assetIds = draftAssetRefs.map(a => a.id)
    void Promise.resolve(
      onSend(trimmed, draftAttachments, assetIds.length > 0 ? assetIds : undefined),
    ).then(accepted => {
      if (accepted === false) {
        setText(prev => (prev === '' ? draftText : prev))
        setAttachments(prev => (prev.length === 0 ? draftAttachments : prev))
        setAssetRefs(prev => (prev.length === 0 ? draftAssetRefs : prev))
      }
    })
  }

  const showModelSelector = Boolean(model && onModelSelect)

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

        {(attachments.length > 0 || assetRefs.length > 0) && (
          <div className="mb-2 flex flex-wrap gap-2 px-1">
            {assetRefs.map(asset => (
              <div
                key={asset.id}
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
                  onClick={() => setAssetRefs(prev => prev.filter(a => a.id !== asset.id))}
                  className="rounded p-0.5 text-[var(--at-ink-muted)] hover:text-rose-500"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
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
                    onClick={() => setAttachments(prev => prev.filter((_, idx) => idx !== i))}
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
                    onClick={() => setAttachments(prev => prev.filter((_, idx) => idx !== i))}
                    className="rounded p-0.5 text-[var(--at-ink-muted)] hover:text-rose-500"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              )
            })}
          </div>
        )}

        <textarea
          rows={2}
          value={text}
          onChange={e => setText(e.target.value)}
          onPaste={e => {
            if (e.clipboardData.files.length > 0) void handleFiles(e.clipboardData.files)
          }}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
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
              onClick={submit}
              disabled={disabled || (!text.trim() && attachments.length === 0 && assetRefs.length === 0)}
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
