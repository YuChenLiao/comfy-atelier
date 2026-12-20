import { useEffect, useState } from 'react'
import { BookmarkPlus, Check, Copy, Layers, MessageSquarePlus, X } from 'lucide-react'
import type { MaterialCollectionHitDto, MaterialHitDto } from '@atelier/shared'
import { buildMaterialMediaUrl, cropViewportStyle, MATERIAL_ROLE_LABELS } from './crop-style.js'

interface MaterialDetailModalProps {
  entry?: MaterialHitDto
  collection?: MaterialCollectionHitDto
  onClose: () => void
  onAddEntryToChat?: (entry: MaterialHitDto, slot?: string) => void
  onAddCollectionToChat?: (col: MaterialCollectionHitDto) => void
  onCollectEntry?: (entry: MaterialHitDto, slot?: string) => void
  onCloneCollection?: (col: MaterialCollectionHitDto) => void
}

export function MaterialDetailModal({
  entry,
  collection,
  onClose,
  onAddEntryToChat,
  onAddCollectionToChat,
  onCollectEntry,
  onCloneCollection,
}: MaterialDetailModalProps) {
  const [activeSlot, setActiveSlot] = useState(entry?.media[0]?.slot ?? '')
  const [showFullSheet, setShowFullSheet] = useState(false)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    setActiveSlot(entry?.media[0]?.slot ?? '')
    setShowFullSheet(false)
  }, [entry?.ref])

  const copyPrompt = (text?: string): void => {
    if (!text || !navigator.clipboard?.writeText) return
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1400)
    }).catch(() => {})
  }

  if (collection) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs" onClick={onClose}>
        <div
          className="flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-[var(--at-border-strong)] bg-[var(--at-surface)] text-[var(--at-ink)] shadow-2xl"
          onClick={e => e.stopPropagation()}
        >
          <div className="flex items-center justify-between border-b border-[var(--at-border)] px-4 py-3">
            <div className="flex items-center gap-2">
              <Layers className="h-4 w-4 text-[var(--at-accent)]" />
              <h3 className="text-sm font-semibold">{collection.name}</h3>
              <span className="rounded bg-[var(--at-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--at-ink-muted)]">
                {collection.packName}
              </span>
            </div>
            <button type="button" onClick={onClose} className="rounded-lg p-1 text-[var(--at-ink-muted)] hover:bg-[var(--at-hover)]">
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 space-y-3 overflow-y-auto p-4 text-xs">
            {collection.description && (
              <p className="leading-relaxed text-[var(--at-ink-secondary)]">{collection.description}</p>
            )}
            {collection.palette && (
              <div>
                <div className="mb-1 text-[11px] text-[var(--at-ink-muted)]">配色方案</div>
                <div className="rounded-lg bg-[var(--at-elevated)] px-2.5 py-1.5">{collection.palette}</div>
              </div>
            )}
            {collection.prompt && (
              <div>
                <div className="mb-1 flex items-center justify-between text-[11px] text-[var(--at-ink-muted)]">
                  <span>预拼提示词</span>
                  <button type="button" onClick={() => copyPrompt(collection.prompt)} className="inline-flex items-center gap-1 text-[10px] hover:text-[var(--at-ink)]">
                    {copied ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                    {copied ? '已复制' : '复制'}
                  </button>
                </div>
                <div className="whitespace-pre-wrap rounded-lg bg-[var(--at-elevated)] p-2.5 font-mono text-[11px]">
                  {collection.prompt}
                </div>
              </div>
            )}
            <div>
              <div className="mb-1 text-[11px] text-[var(--at-ink-muted)]">包含成员 ({collection.refs.length})</div>
              <div className="flex flex-wrap gap-1.5">
                {collection.refs.map(r => (
                  <span key={r} className="rounded-md border border-[var(--at-border)] bg-[var(--at-elevated)] px-2 py-0.5 font-mono text-[11px]">
                    {r}
                  </span>
                ))}
              </div>
            </div>
          </div>

          <div className="flex gap-2 border-t border-[var(--at-border)] p-3">
            {collection.packId !== 'personal' && onCloneCollection && (
              <button
                type="button"
                onClick={() => {
                  onCloneCollection(collection)
                  onClose()
                }}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-3 py-2 text-xs font-medium hover:bg-[var(--at-hover)]"
              >
                <BookmarkPlus className="h-3.5 w-3.5" /> 另存到我的组合卡
              </button>
            )}
            {onAddCollectionToChat && (
              <button
                type="button"
                onClick={() => {
                  onAddCollectionToChat(collection)
                  onClose()
                }}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-[var(--at-accent)] px-3 py-2 text-xs font-semibold text-[var(--at-accent-fg)] hover:bg-[var(--at-accent-hover)]"
              >
                <MessageSquarePlus className="h-3.5 w-3.5" /> 加入对话
              </button>
            )}
          </div>
        </div>
      </div>
    )
  }

  if (!entry) return null

  const currentMedia = entry.media.find(m => m.slot === activeSlot) ?? entry.media[0]
  const imgUrl = currentMedia ? buildMaterialMediaUrl(entry, currentMedia, 'full') : ''
  const designTip = typeof entry.extra?.designTip === 'string' ? entry.extra.designTip : ''

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs" onClick={onClose}>
      <div
        className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[var(--at-border-strong)] bg-[var(--at-surface)] text-[var(--at-ink)] shadow-2xl md:flex-row"
        onClick={e => e.stopPropagation()}
      >
        {currentMedia && (
          <div className="flex flex-1 flex-col items-center justify-center bg-neutral-100 p-4 dark:bg-[#090a0d]">
            <div className="flex flex-1 items-center justify-center overflow-hidden">
              {currentMedia.crop && !showFullSheet ? (
                <div
                  aria-label={entry.name}
                  style={cropViewportStyle(imgUrl, currentMedia.crop, currentMedia.aspect)}
                  className="w-72 max-w-full rounded-lg shadow"
                />
              ) : (
                <img src={imgUrl} alt={entry.name} className="max-h-[68vh] max-w-full rounded-lg object-contain" />
              )}
            </div>

            {(entry.media.length > 1 || currentMedia.crop) && (
              <div className="mt-3 flex flex-wrap items-center justify-center gap-1.5">
                {entry.media.length > 1 && entry.media.map(m => (
                  <button
                    key={m.slot}
                    type="button"
                    onClick={() => setActiveSlot(m.slot)}
                    className={`rounded-md border px-2 py-1 text-[11px] transition ${
                      m.slot === currentMedia.slot
                        ? 'border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] font-medium text-[var(--at-accent)]'
                        : 'border-[var(--at-border)] bg-[var(--at-surface)] text-[var(--at-ink-secondary)]'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
                {currentMedia.crop && (
                  <button
                    type="button"
                    onClick={() => setShowFullSheet(v => !v)}
                    className="rounded-md border border-[var(--at-border)] bg-[var(--at-surface)] px-2 py-1 text-[11px] text-[var(--at-ink-secondary)]"
                  >
                    {showFullSheet ? '查看单格' : '查看整板'}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        <div className="flex w-full shrink-0 flex-col border-t border-[var(--at-border)] p-4 md:w-88 md:border-l md:border-t-0">
          <div className="mb-3 flex items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold">{entry.name}</h3>
              <div className="mt-1 flex flex-wrap gap-1 text-[10px]">
                <span className="rounded bg-[var(--at-accent-soft)] px-1.5 py-0.5 text-[var(--at-accent)]">
                  {MATERIAL_ROLE_LABELS[entry.role] ?? entry.role}
                </span>
                <span className="rounded bg-[var(--at-elevated)] px-1.5 py-0.5 text-[var(--at-ink-muted)]">
                  {entry.packName}
                </span>
                <span className="rounded bg-[var(--at-elevated)] px-1.5 py-0.5 font-mono text-[var(--at-ink-muted)]">
                  {entry.ref}
                </span>
              </div>
            </div>
            <button type="button" onClick={onClose} className="rounded-lg p-1 text-[var(--at-ink-muted)] hover:bg-[var(--at-hover)]">
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 space-y-2.5 overflow-y-auto pr-1 text-xs">
            {entry.en && (
              <div>
                <div className="text-[10px] text-[var(--at-ink-muted)]">英文术语</div>
                <div className="mt-0.5 font-mono text-[var(--at-ink)]">{entry.en}</div>
              </div>
            )}
            {entry.taxonomy.length > 0 && (
              <div>
                <div className="text-[10px] text-[var(--at-ink-muted)]">分类</div>
                <div className="mt-0.5 text-[var(--at-ink-secondary)]">{entry.taxonomy.join(' / ')}</div>
              </div>
            )}
            {entry.description && (
              <div>
                <div className="text-[10px] text-[var(--at-ink-muted)]">简介</div>
                <p className="mt-0.5 leading-relaxed text-[var(--at-ink-secondary)]">{entry.description}</p>
              </div>
            )}
            {designTip && (
              <div>
                <div className="text-[10px] text-[var(--at-ink-muted)]">设计要点</div>
                <p className="mt-0.5 leading-relaxed text-[var(--at-ink-secondary)]">{designTip}</p>
              </div>
            )}
            {entry.prompt && (
              <div>
                <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--at-ink-muted)]">
                  <span>正向提示词</span>
                  <button type="button" onClick={() => copyPrompt(entry.prompt)} className="inline-flex items-center gap-1 hover:text-[var(--at-ink)]">
                    {copied ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                    {copied ? '已复制' : '复制'}
                  </button>
                </div>
                <div className="whitespace-pre-wrap rounded-lg bg-[var(--at-elevated)] p-2.5 font-mono text-[11px] leading-relaxed">
                  {entry.prompt}
                </div>
              </div>
            )}
            {entry.negativePrompt && (
              <div>
                <div className="mb-1 text-[10px] text-[var(--at-ink-muted)]">负向提示词</div>
                <div className="whitespace-pre-wrap rounded-lg bg-[var(--at-elevated)] p-2.5 font-mono text-[11px] text-[var(--at-ink-secondary)]">
                  {entry.negativePrompt}
                </div>
              </div>
            )}
            {entry.tags.length > 0 && (
              <div className="flex flex-wrap gap-1 pt-1">
                {entry.tags.slice(0, 20).map(tag => (
                  <span key={tag} className="rounded bg-[var(--at-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--at-ink-secondary)]">
                    #{tag}
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="mt-4 flex gap-2 border-t border-[var(--at-border)] pt-3">
            {entry.packId !== 'personal' && onCollectEntry && (
              <button
                type="button"
                onClick={() => {
                  onCollectEntry(entry, currentMedia?.slot)
                  onClose()
                }}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-3 py-2 text-xs font-medium hover:bg-[var(--at-hover)]"
              >
                <BookmarkPlus className="h-3.5 w-3.5" /> 收进我的素材
              </button>
            )}
            {onAddEntryToChat && (
              <button
                type="button"
                onClick={() => {
                  onAddEntryToChat(entry, currentMedia?.slot)
                  onClose()
                }}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-[var(--at-accent)] px-3 py-2 text-xs font-semibold text-[var(--at-accent-fg)] hover:bg-[var(--at-accent-hover)]"
              >
                <MessageSquarePlus className="h-3.5 w-3.5" /> 加入对话
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
