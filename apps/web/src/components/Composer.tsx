import { useRef, useState } from 'react'
import { ArrowUp, ImagePlus, Square, X } from 'lucide-react'
import { api } from '../api/client.js'

export interface AttachedImage {
  uploadId: string
  path: string
  name: string
  mime: string
}

interface ComposerProps {
  disabled?: boolean
  isStreaming: boolean
  onSend: (text: string, images: AttachedImage[]) => Promise<boolean> | boolean | void
  onStop: () => void
}

export function Composer({ disabled, isStreaming, onSend, onStop }: ComposerProps) {
  const [text, setText] = useState('')
  const [images, setImages] = useState<AttachedImage[]>([])
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  const handleFiles = async (files: FileList | null): Promise<void> => {
    if (!files || files.length === 0) return
    setUploading(true)
    setUploadError('')
    try {
      for (const file of Array.from(files)) {
        if (!file.type.startsWith('image/')) continue
        const uploaded = await api.uploadMedia(file)
        setImages(prev => [
          ...prev,
          { uploadId: uploaded.id, path: uploaded.path, name: uploaded.name, mime: uploaded.mime },
        ])
      }
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : '参考图上传失败')
    } finally {
      setUploading(false)
    }
  }

  const submit = (): void => {
    const trimmed = text.trim()
    if ((!trimmed && images.length === 0) || isStreaming || disabled) return
    const draftText = text
    const draftImages = images
    setText('')
    setImages([])
    setUploadError('')
    void Promise.resolve(onSend(trimmed, draftImages)).then(accepted => {
      if (accepted === false) {
        setText(prev => (prev === '' ? draftText : prev))
        setImages(prev => (prev.length === 0 ? draftImages : prev))
      }
    })
  }

  return (
    <div className="border-t border-white/[0.07] bg-[#0d0f14]/90 px-4 py-3 backdrop-blur">
      <div className="mx-auto max-w-3xl rounded-2xl border border-white/[0.1] bg-[#14171f] p-2.5 shadow-inner focus-within:border-amber-400/40">
        {uploadError && (
          <div className="mb-1.5 rounded-lg bg-rose-500/10 px-2.5 py-1 text-[11px] text-rose-300">
            {uploadError}
          </div>
        )}
        {images.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-2 px-1">
            {images.map((img, i) => (
              <div key={`${img.path}-${i}`} className="group relative h-14 w-14 overflow-hidden rounded-lg border border-white/[0.1]">
                <img src={api.mediaUrl(img.path)} alt={img.name} className="h-full w-full object-cover" />
                <button
                  type="button"
                  onClick={() => setImages(prev => prev.filter((_, idx) => idx !== i))}
                  className="absolute right-0.5 top-0.5 rounded-full bg-black/75 p-0.5 text-zinc-200 opacity-0 transition group-hover:opacity-100"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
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
          placeholder="描述你想生成的画面，或粘贴/上传参考图… (Enter 发送，Shift+Enter 换行)"
          className="w-full resize-none bg-transparent px-1.5 text-sm text-zinc-100 placeholder:text-zinc-500 outline-none"
        />

        <div className="mt-1.5 flex items-center justify-between px-1">
          <div className="flex items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={e => {
                void handleFiles(e.target.files)
                e.target.value = ''
              }}
            />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              disabled={uploading}
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-zinc-400 transition hover:bg-white/[0.06] hover:text-zinc-200"
            >
              <ImagePlus className="h-3.5 w-3.5" />
              {uploading ? '上传中…' : '参考图'}
            </button>
          </div>

          {isStreaming ? (
            <button
              type="button"
              onClick={onStop}
              className="inline-flex items-center gap-1 rounded-lg bg-rose-500/20 px-3 py-1.5 text-xs font-medium text-rose-200 ring-1 ring-rose-500/40 transition hover:bg-rose-500/30"
            >
              <Square className="h-3 w-3 fill-current" />
              停止
            </button>
          ) : (
            <button
              type="button"
              onClick={submit}
              disabled={disabled || (!text.trim() && images.length === 0)}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-amber-400 text-zinc-950 transition hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-35"
            >
              <ArrowUp className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
