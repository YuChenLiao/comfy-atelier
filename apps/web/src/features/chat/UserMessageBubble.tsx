import { useState } from 'react'
import { Check, Film, GitFork, Layers, Music, Pencil, RotateCcw, Sparkles, X } from 'lucide-react'
import type {
  AssetRefPart,
  MaterialRefPart,
  MessageDto,
  RegionEditPart,
  SkillInvokePart,
} from '@atelier/shared'
import { api } from '../../api/client.js'
import { cropViewportStyle, MATERIAL_ROLE_LABELS, materialRefKey } from '../materials/index.js'
import { SkillInvokeChip } from './EmptyWelcomeView.js'
import { RegionEditBubbleCard } from './RegionEditBubbleCard.js'

interface UserMessageBubbleProps {
  message: MessageDto
  disabled?: boolean
  onOpenAssetRef?: (refPart: AssetRefPart) => void
  onOpenMaterialRef?: (refPart: MaterialRefPart) => void
  onEditResend?: (messageId: string, editedText: string) => void
  onRegenerate?: (messageId: string) => void
  onFork?: (messageId: string) => void
}

export function UserMessageBubble({
  message,
  disabled,
  onOpenAssetRef,
  onOpenMaterialRef,
  onEditResend,
  onRegenerate,
  onFork,
}: UserMessageBubbleProps) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const notices = message.parts.filter(p => p.type === 'notice')
  const texts = message.parts.filter(p => p.type === 'text')
  const mediaParts = message.parts.filter(p => p.type === 'image')
  const assetRefParts = message.parts.filter((p): p is AssetRefPart => p.type === 'asset_ref')
  const materialRefParts = message.parts.filter((p): p is MaterialRefPart => p.type === 'material_ref')
  const regionEditParts = message.parts.filter((p): p is RegionEditPart => p.type === 'region_edit')
  const skillInvokeParts = message.parts.filter((p): p is SkillInvokePart => p.type === 'skill_invoke')

  if (
    notices.length > 0
    && texts.length === 0
    && mediaParts.length === 0
    && assetRefParts.length === 0
    && materialRefParts.length === 0
    && regionEditParts.length === 0
    && skillInvokeParts.length === 0
  ) {
    return (
      <div className="flex items-center justify-center py-1">
        <div className="inline-flex items-center gap-2 rounded-full border border-[var(--at-border)] bg-[var(--at-elevated)] px-3 py-1 text-[11px] text-[var(--at-ink-muted)]">
          <Sparkles className="h-3 w-3 text-[var(--at-accent)]" />
          <span>后台出图已完成 · 助手自动汇报</span>
        </div>
      </div>
    )
  }

  const joinedText = texts.map(t => t.text).join('\n')
  const hasNonText = mediaParts.length > 0 || assetRefParts.length > 0 || materialRefParts.length > 0 || regionEditParts.length > 0
  const showActions = Boolean(!editing && (onEditResend || onRegenerate || onFork))

  const beginEdit = (): void => {
    setDraft(joinedText)
    setEditing(true)
  }

  const submitEdit = (): void => {
    if (disabled) return
    const trimmed = draft.trim()
    if (!trimmed && !hasNonText) return
    setEditing(false)
    onEditResend?.(message.id, trimmed)
  }

  return (
    <div className="group flex flex-col items-end">
      <div className="max-w-[82%] space-y-2 rounded-2xl rounded-tr-sm border border-[var(--at-user-border)] bg-[var(--at-user-bg)] px-4 py-2.5 text-sm text-[var(--at-ink)]">
        {assetRefParts.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {assetRefParts.map(refPart => (
              <button
                key={refPart.assetId}
                type="button"
                onClick={() => onOpenAssetRef?.(refPart)}
                className="flex max-w-[260px] items-center gap-2 rounded-lg border border-[var(--at-accent-border)] bg-[var(--at-surface)] p-1.5 text-left transition hover:border-[var(--at-accent)]"
              >
                {refPart.kind === 'image' ? (
                  <img
                    src={api.assetThumbUrl(refPart.assetId)}
                    alt={refPart.name}
                    className="h-11 w-11 shrink-0 rounded-md object-cover"
                  />
                ) : (
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md bg-[var(--at-elevated)] text-[var(--at-accent)]">
                    <Sparkles className="h-4 w-4" />
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1 text-[11px] font-medium">
                    <span className="rounded bg-[var(--at-accent-soft)] px-1 py-0.5 text-[9px] text-[var(--at-accent)]">引用</span>
                    <span className="truncate text-[var(--at-ink)]">{refPart.workflowId || refPart.name}</span>
                  </div>
                  <div className="mt-0.5 truncate text-[10px] text-[var(--at-ink-muted)]">
                    {refPart.width && refPart.height ? `${refPart.width}×${refPart.height}` : refPart.name}
                    {refPart.seed ? ` · seed ${refPart.seed}` : ''}
                  </div>
                  {refPart.promptSummary && (
                    <div className="truncate text-[10px] text-[var(--at-ink-secondary)]">
                      {refPart.promptSummary}
                    </div>
                  )}
                </div>
              </button>
            ))}
          </div>
        )}
        {materialRefParts.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {materialRefParts.map(refPart => {
              const key = materialRefKey(refPart)
              const imgUrl = refPart.hasImage
                ? (refPart.crop && refPart.imageFile
                    ? api.materialImageUrl({ pack: refPart.packId, file: refPart.imageFile })
                    : api.materialImageUrl({ ref: refPart.ref, slot: refPart.slot, size: 'thumb' }))
                : ''
              const roleLabel = refPart.kind === 'collection'
                ? '组合卡'
                : (refPart.role ? MATERIAL_ROLE_LABELS[refPart.role] : refPart.packName)
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => onOpenMaterialRef?.(refPart)}
                  className="flex max-w-[260px] items-center gap-2 rounded-lg border border-[var(--at-accent-border)] bg-[var(--at-surface)] p-1.5 text-left transition hover:border-[var(--at-accent)]"
                >
                  {imgUrl ? (
                    refPart.crop ? (
                      <div
                        aria-label={refPart.name}
                        style={cropViewportStyle(imgUrl, refPart.crop, 1)}
                        className="h-11 w-11 shrink-0 rounded-md"
                      />
                    ) : (
                      <img
                        src={imgUrl}
                        alt={refPart.name}
                        className="h-11 w-11 shrink-0 rounded-md object-cover"
                      />
                    )
                  ) : (
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md bg-[var(--at-elevated)] text-[var(--at-accent)]">
                      {refPart.kind === 'collection' ? <Layers className="h-4 w-4" /> : <Sparkles className="h-4 w-4" />}
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1 text-[11px] font-medium">
                      <span className="rounded bg-[var(--at-accent-soft)] px-1 py-0.5 text-[9px] text-[var(--at-accent)]">素材</span>
                      <span className="truncate text-[var(--at-ink)]">{refPart.name}</span>
                    </div>
                    <div className="mt-0.5 truncate text-[10px] text-[var(--at-ink-muted)]">
                      {roleLabel}{refPart.slotLabel ? ` · ${refPart.slotLabel}` : ''}
                    </div>
                    {refPart.promptSummary && (
                      <div className="truncate text-[10px] text-[var(--at-ink-secondary)]">
                        {refPart.promptSummary}
                      </div>
                    )}
                  </div>
                </button>
              )
            })}
          </div>
        )}
        {regionEditParts.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {regionEditParts.map((rePart, idx) => (
              <RegionEditBubbleCard key={`${rePart.annotatedPath}-${idx}`} part={rePart} />
            ))}
          </div>
        )}
        {mediaParts.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {mediaParts.map((att, i) => {
              const isImage = !att.mime || att.mime.startsWith('image/')
              const isVideo = att.mime?.startsWith('video/')
              return isImage ? (
                <img
                  key={`${att.path}-${i}`}
                  src={api.mediaUrl(att.path)}
                  alt={att.name || '附件'}
                  className="h-20 w-20 rounded-lg border border-[var(--at-border-strong)] object-cover"
                />
              ) : (
                <div
                  key={`${att.path}-${i}`}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2.5 py-1.5 text-xs text-[var(--at-ink)]"
                >
                  {isVideo ? (
                    <Film className="h-3.5 w-3.5 text-[var(--at-accent)]" />
                  ) : (
                    <Music className="h-3.5 w-3.5 text-[var(--at-accent)]" />
                  )}
                  <span className="max-w-[180px] truncate">{att.name || '媒体附件'}</span>
                </div>
              )
            })}
          </div>
        )}
        {editing ? (
          <div className="min-w-[260px] space-y-2">
            <textarea
              rows={3}
              autoFocus
              aria-label="编辑消息内容"
              value={draft}
              disabled={disabled}
              onChange={e => setDraft(e.target.value)}
              onKeyDown={e => {
                if (e.nativeEvent.isComposing) return
                if (e.key === 'Escape') {
                  e.preventDefault()
                  setEditing(false)
                } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault()
                  submitEdit()
                }
              }}
              className="at-input w-full py-1.5 text-sm leading-relaxed"
            />
            <div className="flex items-center justify-end gap-1.5 text-xs">
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2 py-1 text-[var(--at-ink-secondary)] hover:bg-[var(--at-hover)]"
              >
                <X className="h-3 w-3" />
                取消
              </button>
              <button
                type="button"
                disabled={disabled || (!draft.trim() && !hasNonText)}
                onClick={submitEdit}
                className="inline-flex items-center gap-1 rounded-md bg-[var(--at-accent)] px-2.5 py-1 font-medium text-[var(--at-accent-fg)] hover:bg-[var(--at-accent-hover)] disabled:opacity-45"
              >
                <Check className="h-3 w-3" />
                保存重发
              </button>
            </div>
          </div>
        ) : (
          texts.map((t, i) => (
            <div key={i} className="whitespace-pre-wrap leading-relaxed">
              {t.text}
            </div>
          ))
        )}
        {skillInvokeParts.length > 0 && (
          <div className="space-y-1.5 pt-0.5">
            {skillInvokeParts.map(sp => (
              <SkillInvokeChip key={sp.skillId} part={sp} />
            ))}
          </div>
        )}
      </div>
      {showActions && (
        <div className="mt-1 flex items-center gap-1 opacity-0 transition group-hover:opacity-100 focus-within:opacity-100">
          {onEditResend && (
            <button
              type="button"
              disabled={disabled}
              aria-label="编辑重发"
              title="编辑并从此处重新生成（保留资产库已有成图）"
              onClick={beginEdit}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--at-ink-muted)] hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)] disabled:opacity-40"
            >
              <Pencil className="h-3 w-3" />
              编辑
            </button>
          )}
          {onRegenerate && (
            <button
              type="button"
              disabled={disabled}
              aria-label="重试此轮"
              title="用当前模型与思考等级重试本轮"
              onClick={() => onRegenerate(message.id)}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--at-ink-muted)] hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)] disabled:opacity-40"
            >
              <RotateCcw className="h-3 w-3" />
              重试
            </button>
          )}
          {onFork && (
            <button
              type="button"
              disabled={disabled}
              aria-label="从此分叉"
              title="从这条消息创建独立分支会话"
              onClick={() => onFork(message.id)}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-[var(--at-ink-muted)] hover:bg-[var(--at-hover)] hover:text-[var(--at-accent)] disabled:opacity-40"
            >
              <GitFork className="h-3 w-3" />
              分叉
            </button>
          )}
        </div>
      )}
    </div>
  )
}
