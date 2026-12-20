import { useEffect, useRef, useState } from 'react'
import {
  BookmarkPlus,
  FileText,
  Maximize2,
  MessageSquarePlus,
  MoreHorizontal,
  Pencil,
  Trash2,
} from 'lucide-react'
import type { MaterialHitDto } from '@atelier/shared'
import { buildMaterialMediaUrl, cropViewportStyle, MATERIAL_ROLE_LABELS } from './crop-style.js'

interface MaterialCardProps {
  item: MaterialHitDto
  showPackBadge?: boolean
  busy?: boolean
  onOpen: (item: MaterialHitDto) => void
  onAddToChat: (item: MaterialHitDto) => void
  onCollect?: (item: MaterialHitDto) => void
  onEdit?: (item: MaterialHitDto) => void
  onDelete?: (item: MaterialHitDto) => void
  onCopyPrompt?: (item: MaterialHitDto) => void
}

export function MaterialCard({
  item,
  showPackBadge,
  busy,
  onOpen,
  onAddToChat,
  onCollect,
  onEdit,
  onDelete,
  onCopyPrompt,
}: MaterialCardProps) {
  const [imgBroken, setImgBroken] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!menuOpen) return
    const handleOutside = (ev: MouseEvent): void => {
      if (menuRef.current && !menuRef.current.contains(ev.target as Node)) setMenuOpen(false)
    }
    document.addEventListener('mousedown', handleOutside)
    return () => document.removeEventListener('mousedown', handleOutside)
  }, [menuOpen])

  const cover = item.media[0]
  const isPersonal = item.packId === 'personal'
  const coverUrl = cover ? buildMaterialMediaUrl(item, cover, 'thumb') : ''

  return (
    <article className="flex flex-col overflow-hidden rounded-xl border border-[var(--at-border-strong)] bg-[var(--at-surface)] shadow-2xs transition hover:border-[var(--at-accent-border)]">
      {/* 媒体展示区 */}
      <div
        onClick={() => onOpen(item)}
        role="button"
        tabIndex={0}
        onKeyDown={e => { if (e.key === 'Enter') onOpen(item) }}
        className="relative cursor-pointer overflow-hidden bg-[var(--at-elevated)]"
      >
        {!cover ? (
          <div className="flex min-h-[116px] flex-col justify-between p-2.5">
            <span className="inline-flex w-fit rounded bg-[var(--at-accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--at-accent)]">
              {MATERIAL_ROLE_LABELS[item.role] ?? item.role}
            </span>
            <p className="mt-2 line-clamp-4 text-[11px] leading-relaxed text-[var(--at-ink-secondary)]">
              {item.prompt || item.description || item.name}
            </p>
          </div>
        ) : cover.crop ? (
          <div
            aria-label={item.name}
            style={cropViewportStyle(coverUrl, cover.crop, cover.aspect)}
            className="w-full"
          />
        ) : imgBroken ? (
          <div className="flex h-32 items-center justify-center text-[11px] text-[var(--at-ink-muted)]">
            图片加载失败
          </div>
        ) : (
          <img
            src={coverUrl}
            alt={item.name}
            loading="lazy"
            decoding="async"
            onError={() => setImgBroken(true)}
            className="block max-h-56 w-full object-contain"
          />
        )}

        <div className="pointer-events-none absolute left-1.5 top-1.5 flex flex-wrap gap-1">
          {showPackBadge && (
            <span className="rounded bg-black/65 px-1.5 py-0.5 text-[9px] text-white backdrop-blur-xs">
              {item.packName}
            </span>
          )}
          {item.media.length > 1 && (
            <span className="rounded bg-black/65 px-1.5 py-0.5 text-[9px] text-white backdrop-blur-xs">
              {item.media.length} 视角
            </span>
          )}
        </div>
      </div>

      {/* 文字摘要 */}
      <div className="px-2.5 pt-2">
        <div
          onClick={() => onOpen(item)}
          title={item.name}
          className="cursor-pointer truncate text-xs font-medium text-[var(--at-ink)] hover:text-[var(--at-accent)]"
        >
          {item.name}
        </div>
        {(item.en || item.subtitle) && (
          <div title={item.en || item.subtitle} className="mt-0.5 truncate text-[10px] text-[var(--at-ink-muted)]">
            {item.en || item.subtitle}
          </div>
        )}
      </div>

      {/* 底部精简操作栏：统一「加入对话」+ 收藏/编辑删除 + 更多(···) */}
      <div className="mt-2 flex items-center justify-between border-t border-[var(--at-border)] px-1.5 py-1">
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            title="加入对话（引用素材与提示词）"
            aria-label="加入对话"
            disabled={busy}
            onClick={() => onAddToChat(item)}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium text-[var(--at-accent)] transition hover:bg-[var(--at-accent-soft)] disabled:opacity-45"
          >
            <MessageSquarePlus className="h-3.5 w-3.5" />
            <span>加入对话</span>
          </button>

          {isPersonal ? (
            <>
              {onEdit && (
                <button
                  type="button"
                  title="编辑素材"
                  aria-label="编辑素材"
                  onClick={() => onEdit(item)}
                  className="rounded-md p-1 text-[var(--at-ink-secondary)] transition hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)]"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
              )}
              {onDelete && (
                <button
                  type="button"
                  title="删除素材"
                  aria-label="删除素材"
                  onClick={() => onDelete(item)}
                  className="rounded-md p-1 text-[var(--at-ink-secondary)] transition hover:bg-rose-500/10 hover:text-rose-600 dark:hover:text-rose-300"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </>
          ) : onCollect ? (
            <button
              type="button"
              title="收进我的素材"
              aria-label="收进我的素材"
              disabled={busy}
              onClick={() => onCollect(item)}
              className="rounded-md p-1 text-[var(--at-ink-secondary)] transition hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)] disabled:opacity-45"
            >
              <BookmarkPlus className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>

        <div ref={menuRef} className="relative">
          <button
            type="button"
            title="更多操作"
            aria-label="更多操作"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen(v => !v)}
            className="rounded-md p-1 text-[var(--at-ink-muted)] transition hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)]"
          >
            <MoreHorizontal className="h-3.5 w-3.5" />
          </button>

          {menuOpen && (
            <div className="absolute bottom-full right-0 z-30 mb-1 w-32 overflow-hidden rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-surface)] py-1 text-xs shadow-xl">
              {item.prompt && onCopyPrompt && (
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false)
                    onCopyPrompt(item)
                  }}
                  className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[var(--at-ink)] hover:bg-[var(--at-hover)]"
                >
                  <FileText className="h-3.5 w-3.5 text-[var(--at-ink-muted)]" />
                  复制提示词
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false)
                  onOpen(item)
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
    </article>
  )
}
