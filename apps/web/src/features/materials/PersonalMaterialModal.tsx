import { useRef, useState } from 'react'
import { Check, ImagePlus, Trash2, X } from 'lucide-react'
import type { AssetItemDto, MaterialHitDto, MaterialRole } from '@atelier/shared'
import { api } from '../../api/client.js'
import { buildMaterialMediaUrl, MATERIAL_ROLE_LABELS } from './crop-style.js'

export interface PersonalMaterialInitial {
  mode: 'create' | 'edit'
  entry?: MaterialHitDto
  fromAsset?: AssetItemDto
}

interface PersonalMaterialModalProps {
  initial: PersonalMaterialInitial
  onClose: () => void
  onSaved: (note?: string) => void
}

const ALL_ROLES = Object.keys(MATERIAL_ROLE_LABELS) as MaterialRole[]

interface PendingUploadSlot {
  file: File
  slot: string
  label: string
  previewUrl: string
}

export function PersonalMaterialModal({ initial, onClose, onSaved }: PersonalMaterialModalProps) {
  const editing = initial.mode === 'edit' ? initial.entry : undefined
  const fromAsset = initial.fromAsset

  const [name, setName] = useState(
    editing?.name
      ?? (fromAsset ? (fromAsset.positivePrompt.slice(0, 24) || fromAsset.fileName.replace(/\.[^.]+$/, '')) : ''),
  )
  const [role, setRole] = useState<MaterialRole>(editing?.role ?? 'character')
  const [en, setEn] = useState(editing?.en ?? '')
  const [taxonomyText, setTaxonomyText] = useState((editing?.taxonomy ?? ['默认分类']).join(' / '))
  const [tagsText, setTagsText] = useState(
    (editing?.tags ?? (fromAsset?.workflowId ? [fromAsset.workflowId] : [])).join(', '),
  )
  const [prompt, setPrompt] = useState(editing?.prompt ?? fromAsset?.positivePrompt ?? '')
  const [negativePrompt, setNegativePrompt] = useState(editing?.negativePrompt ?? fromAsset?.negativePrompt ?? '')
  const [description, setDescription] = useState(editing?.description ?? '')
  const [adult, setAdult] = useState(Boolean(editing?.adult))
  const [removeSlots, setRemoveSlots] = useState<string[]>([])
  const [pendingFiles, setPendingFiles] = useState<PendingUploadSlot[]>([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  const existingMedia = (editing?.media ?? []).filter(m => !removeSlots.includes(m.slot))

  const handleAddFiles = (files: FileList | null): void => {
    if (!files || files.length === 0) return
    const next: PendingUploadSlot[] = []
    for (const file of Array.from(files)) {
      if (!file.type.startsWith('image/')) continue
      const idx = existingMedia.length + pendingFiles.length + next.length + 1
      next.push({
        file,
        slot: idx === 1 && existingMedia.length === 0 && !fromAsset ? 'default' : `img_${idx}`,
        label: idx === 1 ? '主图' : `图 ${idx}`,
        previewUrl: URL.createObjectURL(file),
      })
    }
    setPendingFiles(prev => [...prev, ...next].slice(0, 8))
  }

  const handleSave = async (): Promise<void> => {
    if (!name.trim()) {
      setError('素材名称不能为空')
      return
    }
    setSaving(true)
    setError('')
    try {
      const taxonomy = taxonomyText.split('/').map(s => s.trim()).filter(Boolean).slice(0, 2)
      const tags = tagsText.split(/[,，\n]+/).map(s => s.trim()).filter(Boolean)
      const fileSlots = pendingFiles.map(p => ({ slot: p.slot.trim() || 'default', label: p.label.trim() || p.slot }))
      const files = pendingFiles.map(p => p.file)

      if (editing) {
        await api.updatePersonalMaterial(
          editing.id,
          {
            name: name.trim(),
            role,
            en: en.trim(),
            taxonomy,
            tags,
            prompt: prompt.trim(),
            negativePrompt: negativePrompt.trim(),
            description: description.trim(),
            adult,
            removeSlots,
            fileSlots,
          },
          files,
        )
        onSaved('个人素材已更新')
      } else {
        const res = await api.createPersonalMaterial(
          {
            name: name.trim(),
            role,
            en: en.trim(),
            taxonomy,
            tags,
            prompt: prompt.trim(),
            negativePrompt: negativePrompt.trim(),
            description: description.trim(),
            adult,
            fileSlots,
            ...(fromAsset ? { fromAssetId: fromAsset.id, fromAssetSlot: 'default', fromAssetLabel: '参考图' } : {}),
          },
          files,
        )
        onSaved(res.note ?? '已保存到我的素材')
      }
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存素材失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs" onClick={onClose}>
      <div
        className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-[var(--at-border-strong)] bg-[var(--at-surface)] text-xs text-[var(--at-ink)] shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--at-border)] px-5 py-3.5">
          <h3 className="text-sm font-semibold">
            {editing ? '编辑个人素材' : fromAsset ? '将资产存为个人素材' : '新建个人素材'}
          </h3>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-[var(--at-ink-muted)] hover:bg-[var(--at-hover)]">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-5">
          <div className="grid grid-cols-3 gap-2.5">
            <label className="col-span-2 block space-y-1">
              <span className="text-[var(--at-ink-secondary)]">素材名称 *</span>
              <input
                value={name}
                onChange={e => setName(e.target.value)}
                placeholder="例如：白发红瞳少女 OC"
                className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-2 outline-none focus:border-[var(--at-accent)]"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[var(--at-ink-secondary)]">角色类型</span>
              <select
                value={role}
                onChange={e => setRole(e.target.value as MaterialRole)}
                className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-2 outline-none focus:border-[var(--at-accent)]"
              >
                {ALL_ROLES.map(r => (
                  <option key={r} value={r}>{MATERIAL_ROLE_LABELS[r]}</option>
                ))}
              </select>
            </label>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <label className="block space-y-1">
              <span className="text-[var(--at-ink-secondary)]">分类路径（用 / 分隔最多 2 级）</span>
              <input
                value={taxonomyText}
                onChange={e => setTaxonomyText(e.target.value)}
                placeholder="例如：原创角色 / 主角团"
                className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-2 outline-none focus:border-[var(--at-accent)]"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[var(--at-ink-secondary)]">英文名 / 术语</span>
              <input
                value={en}
                onChange={e => setEn(e.target.value)}
                placeholder="可选"
                className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-2 font-mono outline-none focus:border-[var(--at-accent)]"
              />
            </label>
          </div>

          <label className="block space-y-1">
            <span className="text-[var(--at-ink-secondary)]">标签（逗号分隔）</span>
            <input
              value={tagsText}
              onChange={e => setTagsText(e.target.value)}
              placeholder="例如：白发, 红瞳, 日系"
              className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-2 outline-none focus:border-[var(--at-accent)]"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-[var(--at-ink-secondary)]">正向提示词 / 触发词</span>
            <textarea
              rows={3}
              value={prompt}
              onChange={e => setPrompt(e.target.value)}
              placeholder="可直接拼入生图的提示词或 LoRA 触发词"
              className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-2 font-mono outline-none focus:border-[var(--at-accent)]"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-[var(--at-ink-secondary)]">负向提示词（可选）</span>
            <textarea
              rows={2}
              value={negativePrompt}
              onChange={e => setNegativePrompt(e.target.value)}
              className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-2 font-mono outline-none focus:border-[var(--at-accent)]"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-[var(--at-ink-secondary)]">备注说明</span>
            <input
              value={description}
              onChange={e => setDescription(e.target.value)}
              placeholder="可选，记录外观设定或使用要点"
              className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-2 outline-none focus:border-[var(--at-accent)]"
            />
          </label>

          {/* 参考图槽位管理 */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[var(--at-ink-secondary)]">参考图槽位（PNG/JPEG/WebP，单张 ≤ 16MB）</span>
              <input
                ref={fileRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                multiple
                className="hidden"
                onChange={e => {
                  handleAddFiles(e.target.files)
                  e.target.value = ''
                }}
              />
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2 py-1 text-[11px] hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)]"
              >
                <ImagePlus className="h-3.5 w-3.5" /> 添加图片
              </button>
            </div>

            {fromAsset && fromAsset.kind === 'image' && (
              <div className="flex items-center gap-2.5 rounded-lg border border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] p-2">
                <img src={api.assetThumbUrl(fromAsset.id)} alt={fromAsset.fileName} className="h-12 w-12 rounded object-cover" />
                <div className="min-w-0 flex-1 text-[11px]">
                  <div className="font-medium text-[var(--at-accent)]">将自动拷贝资产原图到个人素材库</div>
                  <div className="truncate text-[var(--at-ink-muted)]">{fromAsset.fileName}</div>
                </div>
              </div>
            )}

            {fromAsset && fromAsset.kind !== 'image' && (
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-300">
                当前资产为视频/音频，将仅保存提示词与标签（也可手动补充参考图）。
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              {existingMedia.map(m => (
                <div key={m.slot} className="relative flex items-center gap-2 rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] p-1.5 pr-7">
                  <img
                    src={buildMaterialMediaUrl(editing!, m, 'thumb')}
                    alt={m.label}
                    className="h-10 w-10 rounded object-cover"
                  />
                  <div className="text-[11px]">
                    <div className="font-medium">{m.label}</div>
                    <div className="font-mono text-[10px] text-[var(--at-ink-muted)]">{m.slot}</div>
                  </div>
                  <button
                    type="button"
                    title="移除该槽位"
                    onClick={() => setRemoveSlots(prev => [...prev, m.slot])}
                    className="absolute right-1.5 top-1.5 rounded p-0.5 text-[var(--at-ink-muted)] hover:text-rose-500"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              ))}

              {pendingFiles.map((p, idx) => (
                <div key={`${p.slot}-${idx}`} className="relative flex items-center gap-2 rounded-lg border border-[var(--at-accent-border)] bg-[var(--at-elevated)] p-1.5 pr-7">
                  <img src={p.previewUrl} alt={p.label} className="h-10 w-10 rounded object-cover" />
                  <div className="space-y-0.5">
                    <input
                      value={p.label}
                      onChange={e => setPendingFiles(prev => prev.map((it, i) => (i === idx ? { ...it, label: e.target.value } : it)))}
                      className="w-20 rounded border border-[var(--at-border)] bg-[var(--at-surface)] px-1 py-0.5 text-[10px]"
                      placeholder="槽位标签"
                    />
                    <input
                      value={p.slot}
                      onChange={e => setPendingFiles(prev => prev.map((it, i) => (i === idx ? { ...it, slot: e.target.value } : it)))}
                      className="w-20 rounded border border-[var(--at-border)] bg-[var(--at-surface)] px-1 py-0.5 font-mono text-[10px]"
                      placeholder="slot_id"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setPendingFiles(prev => prev.filter((_, i) => i !== idx))}
                    className="absolute right-1.5 top-1.5 rounded p-0.5 text-[var(--at-ink-muted)] hover:text-rose-500"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          </div>

          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--at-ink-secondary)]">
            <input type="checkbox" checked={adult} onChange={e => setAdult(e.target.checked)} className="accent-[var(--at-accent)]" />
            标记为成人向（启用「只看常规」时自动隐藏）
          </label>
        </div>

        {error && <div className="mx-5 mb-2 rounded-lg bg-rose-500/15 px-3 py-2 text-rose-700 dark:text-rose-200">{error}</div>}

        <div className="flex justify-end gap-2 border-t border-[var(--at-border)] px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-[var(--at-border-strong)] px-3.5 py-2 text-[var(--at-ink-secondary)] hover:bg-[var(--at-hover)]"
          >
            取消
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--at-accent)] px-4 py-2 font-semibold text-[var(--at-accent-fg)] hover:bg-[var(--at-accent-hover)] disabled:opacity-50"
          >
            <Check className="h-3.5 w-3.5" />
            {saving ? '保存中…' : '保存素材'}
          </button>
        </div>
      </div>
    </div>
  )
}
