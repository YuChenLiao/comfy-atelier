import { useCallback, useRef, useState } from 'react'
import {
  BookmarkPlus,
  Check,
  Copy,
  Download,
  FileCode2,
  FileText,
  Film,
  Maximize2,
  MessageSquarePlus,
  MoreHorizontal,
  Music,
  RefreshCw,
  SlidersHorizontal,
  Star,
  Trash2,
} from 'lucide-react'
import type { AssetItemDto } from '@atelier/shared'
import { api } from '../../api/client.js'
import { useClickOutsideOrEscape } from '../../components/index.js'

interface AssetCardProps {
  asset: AssetItemDto
  selecting: boolean
  selected: boolean
  disabled?: boolean
  onToggleSelect: (id: string) => void
  onOpenLightbox: (asset: AssetItemDto) => void
  onRerun: (asset: AssetItemDto) => void
  onDirectRun?: (asset: AssetItemDto) => void
  onToggleFavorite: (asset: AssetItemDto) => void
  onAddToChat: (asset: AssetItemDto) => void
  onTrash: (asset: AssetItemDto) => void
  onSaveAsMaterial?: (asset: AssetItemDto) => void
  onNotify?: (message: string) => void
}

async function copyImageToClipboard(url: string): Promise<void> {
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    throw new Error('当前浏览器不支持图片剪贴板写入')
  }
  const img = new Image()
  img.crossOrigin = 'anonymous'
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve()
    img.onerror = () => reject(new Error('图片加载失败'))
    img.src = url
  })
  const canvas = document.createElement('canvas')
  canvas.width = img.naturalWidth || img.width
  canvas.height = img.naturalHeight || img.height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('画布初始化失败')
  ctx.drawImage(img, 0, 0)
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('图片编码失败')
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
}

export function AssetCard({
  asset,
  selecting,
  selected,
  disabled,
  onToggleSelect,
  onOpenLightbox,
  onRerun,
  onDirectRun,
  onToggleFavorite,
  onAddToChat,
  onTrash,
  onSaveAsMaterial,
  onNotify,
}: AssetCardProps) {
  const [menuOpen, setMenuOpen] = useState(false)
  const [copiedImg, setCopiedImg] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)

  const closeMenu = useCallback(() => setMenuOpen(false), [])
  useClickOutsideOrEscape(menuRef, menuOpen, closeMenu)

  const metaParts: string[] = []
  if (asset.width && asset.height) metaParts.push(`${asset.width}×${asset.height}`)
  if (asset.seed) metaParts.push(`seed ${asset.seed}`)
  else if (asset.workflowId) metaParts.push(asset.workflowId)

  const handleCopyImage = async (): Promise<void> => {
    if (asset.kind !== 'image') {
      onNotify?.('当前仅支持复制图片到剪贴板')
      return
    }
    try {
      await copyImageToClipboard(api.mediaUrl(asset.filePath))
      setCopiedImg(true)
      setTimeout(() => setCopiedImg(false), 1400)
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : '复制图片失败')
    }
  }

  const handleCopyPrompt = (): void => {
    setMenuOpen(false)
    if (!asset.positivePrompt) {
      onNotify?.('该资产没有可复制的提示词')
      return
    }
    void navigator.clipboard?.writeText(asset.positivePrompt).then(() => {
      onNotify?.('已复制正向提示词')
    }).catch(() => {
      onNotify?.('复制提示词失败')
    })
  }

  const handleExportWorkflow = (): void => {
    setMenuOpen(false)
    const link = document.createElement('a')
    link.href = api.assetWorkflowUrl(asset.id)
    link.download = `${asset.fileName.replace(/\.[^.]+$/, '')}.workflow.json`
    link.click()
  }

  const handleDownloadOriginal = (): void => {
    setMenuOpen(false)
    const link = document.createElement('a')
    link.href = api.mediaUrl(asset.filePath)
    link.download = asset.fileName
    link.click()
  }

  return (
    <figure
      className={`group flex flex-col overflow-hidden rounded-xl border bg-[var(--at-surface)] shadow-2xs transition ${
        selecting && selected
          ? 'border-[var(--at-accent)] ring-2 ring-[var(--at-accent)]/30'
          : 'border-[var(--at-border-strong)] hover:border-[var(--at-accent-border)]'
      }`}
    >
      {/* 纯净媒体展示区（零裁剪、自然宽高比、无顶部遮挡） */}
      <div
        onClick={() => (selecting ? onToggleSelect(asset.id) : onOpenLightbox(asset))}
        className="relative cursor-pointer overflow-hidden bg-[var(--at-elevated)]"
      >
        {asset.kind === 'video' ? (
          <div className="relative">
            <video
              src={api.mediaUrl(asset.filePath)}
              muted
              preload="metadata"
              playsInline
              className="block h-auto w-full"
            />
            <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded bg-black/65 px-1.5 py-0.5 text-[10px] text-white">
              <Film className="h-3 w-3" /> 视频
            </span>
          </div>
        ) : asset.kind === 'audio' ? (
          <div className="flex aspect-video flex-col items-center justify-center gap-1.5 px-3 text-[var(--at-ink-secondary)]">
            <Music className="h-7 w-7 text-[var(--at-accent)]" />
            <span className="max-w-full truncate text-[11px]">{asset.fileName}</span>
          </div>
        ) : (
          <img
            src={api.assetThumbUrl(asset.id)}
            alt={asset.positivePrompt || asset.fileName}
            loading="lazy"
            decoding="async"
            draggable={false}
            style={asset.width && asset.height ? { aspectRatio: `${asset.width} / ${asset.height}` } : undefined}
            className="block h-auto w-full object-contain"
          />
        )}

        {selecting && (
          <span
            className={`absolute right-2 top-2 flex h-5 w-5 items-center justify-center rounded-full border text-[11px] font-bold shadow ${
              selected
                ? 'border-[var(--at-accent)] bg-[var(--at-accent)] text-[var(--at-accent-fg)]'
                : 'border-white/80 bg-black/45 text-transparent'
            }`}
          >
            ✓
          </span>
        )}
      </div>

      {/* 标题与元数据 */}
      <figcaption className="px-2.5 pt-2">
        <div
          title={asset.positivePrompt || asset.fileName}
          className="truncate text-xs font-medium text-[var(--at-ink)]"
        >
          {asset.positivePrompt || asset.fileName}
        </div>
        <div className="mt-0.5 truncate text-[10px] text-[var(--at-ink-muted)]">
          {metaParts.join(' · ') || 'Atelier 作品'}
        </div>
      </figcaption>

      {/* 底部独立操作栏：复制图片、换种重跑、收藏、加入对话、回收站 + 更多(···) */}
      {!selecting && (
        <div className="mt-2 flex items-center justify-between border-t border-[var(--at-border)] px-1.5 py-1">
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              title={asset.kind === 'image' ? '复制图片到剪贴板' : '仅支持复制图片'}
              aria-label="复制图片"
              disabled={asset.kind !== 'image'}
              onClick={() => void handleCopyImage()}
              className="rounded-md p-1.5 text-[var(--at-ink-secondary)] transition hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)] disabled:cursor-not-allowed disabled:opacity-35"
            >
              {copiedImg ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              title="换种重跑（0 Token）"
              aria-label="换种重跑"
              disabled={disabled}
              onClick={() => onRerun(asset)}
              className="rounded-md p-1.5 text-[var(--at-ink-secondary)] transition hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)] disabled:cursor-not-allowed disabled:opacity-35"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
            {onDirectRun && asset.workflowId && (
              <button
                type="button"
                title="微调参数直出（0 Token）"
                aria-label="微调参数直出"
                disabled={disabled}
                onClick={() => onDirectRun(asset)}
                className="rounded-md p-1.5 text-[var(--at-ink-secondary)] transition hover:bg-[var(--at-hover)] hover:text-[var(--at-accent)] disabled:cursor-not-allowed disabled:opacity-35"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              title={asset.favorite ? '取消收藏' : '收藏（预留素材库）'}
              aria-label={asset.favorite ? '取消收藏' : '收藏'}
              onClick={() => onToggleFavorite(asset)}
              className={`rounded-md p-1.5 transition hover:bg-[var(--at-hover)] ${
                asset.favorite
                  ? 'text-amber-500 dark:text-amber-300'
                  : 'text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]'
              }`}
            >
              <Star className={`h-3.5 w-3.5 ${asset.favorite ? 'fill-current' : ''}`} />
            </button>
            <button
              type="button"
              title="加入对话（引用参数）"
              aria-label="加入对话"
              onClick={() => onAddToChat(asset)}
              className="rounded-md p-1.5 text-[var(--at-ink-secondary)] transition hover:bg-[var(--at-accent-soft)] hover:text-[var(--at-accent)]"
            >
              <MessageSquarePlus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              title="移入回收站"
              aria-label="移入回收站"
              onClick={() => onTrash(asset)}
              className="rounded-md p-1.5 text-[var(--at-ink-secondary)] transition hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-300"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* 省略号更多菜单 */}
          <div ref={menuRef} className="relative">
            <button
              type="button"
              title="更多操作"
              aria-label="更多操作"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen(v => !v)}
              className="rounded-md p-1.5 text-[var(--at-ink-muted)] transition hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)]"
            >
              <MoreHorizontal className="h-3.5 w-3.5" />
            </button>

            {menuOpen && (
              <div className="absolute bottom-full right-0 z-30 mb-1 w-40 overflow-hidden rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-surface)] py-1 text-xs shadow-xl">
                {onSaveAsMaterial && (
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false)
                      onSaveAsMaterial(asset)
                    }}
                    className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[var(--at-ink)] hover:bg-[var(--at-hover)]"
                  >
                    <BookmarkPlus className="h-3.5 w-3.5 text-[var(--at-ink-muted)]" />
                    <span className="truncate">
                      存为个人素材{asset.kind !== 'image' ? ' (仅提示词)' : ''}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleCopyPrompt}
                  className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[var(--at-ink)] hover:bg-[var(--at-hover)]"
                >
                  <FileText className="h-3.5 w-3.5 text-[var(--at-ink-muted)]" />
                  复制提示词
                </button>
                <button
                  type="button"
                  onClick={handleExportWorkflow}
                  className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[var(--at-ink)] hover:bg-[var(--at-hover)]"
                >
                  <FileCode2 className="h-3.5 w-3.5 text-[var(--at-ink-muted)]" />
                  导出工作流
                </button>
                <button
                  type="button"
                  onClick={handleDownloadOriginal}
                  className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[var(--at-ink)] hover:bg-[var(--at-hover)]"
                >
                  <Download className="h-3.5 w-3.5 text-[var(--at-ink-muted)]" />
                  下载原图
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false)
                    onOpenLightbox(asset)
                  }}
                  className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[var(--at-ink)] hover:bg-[var(--at-hover)]"
                >
                  <Maximize2 className="h-3.5 w-3.5 text-[var(--at-ink-muted)]" />
                  查看详情
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </figure>
  )
}
