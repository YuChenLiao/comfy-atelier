import { useState } from 'react'
import { Check, Layers, X } from 'lucide-react'
import type { MaterialCollectionHitDto } from '@atelier/shared'
import { api } from '../../api/client.js'

interface CollectionEditorModalProps {
  initial?: MaterialCollectionHitDto | null
  onClose: () => void
  onSaved: () => void
}

export function CollectionEditorModal({ initial, onClose, onSaved }: CollectionEditorModalProps) {
  const isEditing = Boolean(initial && initial.packId === 'personal')
  const [name, setName] = useState(initial?.name ?? '')
  const [description, setDescription] = useState(initial?.description ?? '')
  const [palette, setPalette] = useState(initial?.palette ?? '')
  const [refsText, setRefsText] = useState((initial?.refs ?? []).join('\n'))
  const [prompt, setPrompt] = useState(initial?.prompt ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const handleSave = async (): Promise<void> => {
    if (!name.trim()) {
      setError('组合卡名称不能为空')
      return
    }
    setSaving(true)
    setError('')
    try {
      const refs = refsText
        .split(/[\n,]+/)
        .map(s => s.trim())
        .filter(Boolean)
      await api.upsertPersonalCollection({
        ...(isEditing && initial ? { id: initial.id } : {}),
        name: name.trim(),
        description: description.trim() || undefined,
        palette: palette.trim() || undefined,
        refs,
        prompt: prompt.trim() || undefined,
      })
      onSaved()
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存组合卡失败')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs" onClick={onClose}>
      <div
        className="w-full max-w-lg rounded-2xl border border-[var(--at-border-strong)] bg-[var(--at-surface)] p-5 text-xs text-[var(--at-ink)] shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Layers className="h-4 w-4 text-[var(--at-accent)]" />
            <h3 className="text-sm font-semibold">{isEditing ? '编辑个人组合卡' : '新建个人组合卡'}</h3>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-[var(--at-ink-muted)] hover:bg-[var(--at-hover)]">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3">
          <label className="block space-y-1">
            <span className="text-[var(--at-ink-secondary)]">组合卡名称 *</span>
            <input
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder="例如：春季樱花少女整套搭配"
              className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-2 outline-none focus:border-[var(--at-accent)]"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[var(--at-ink-secondary)]">简介</span>
            <input
              value={description}
              onChange={e => setDescription(e.target.value)}
              placeholder="可选，记录搭配说明或场景"
              className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-2 outline-none focus:border-[var(--at-accent)]"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[var(--at-ink-secondary)]">配色方案</span>
            <input
              value={palette}
              onChange={e => setPalette(e.target.value)}
              placeholder="例如：樱粉 + 象牙白 + 浅金"
              className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-2 outline-none focus:border-[var(--at-accent)]"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[var(--at-ink-secondary)]">成员引用列表（每行一个 ref，如 personal:oc_1 或 atlas:HT012）</span>
            <textarea
              rows={3}
              value={refsText}
              onChange={e => setRefsText(e.target.value)}
              className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-2 font-mono outline-none focus:border-[var(--at-accent)]"
            />
          </label>
          <label className="block space-y-1">
            <span className="text-[var(--at-ink-secondary)]">预拼提示词</span>
            <textarea
              rows={3}
              value={prompt}
              onChange={e => setPrompt(e.target.value)}
              placeholder="可直接拼入生图的组合提示词"
              className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-2 font-mono outline-none focus:border-[var(--at-accent)]"
            />
          </label>
        </div>

        {error && <div className="mt-3 rounded-lg bg-rose-500/15 px-3 py-2 text-rose-700 dark:text-rose-200">{error}</div>}

        <div className="mt-5 flex justify-end gap-2">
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
            {saving ? '保存中…' : '保存组合卡'}
          </button>
        </div>
      </div>
    </div>
  )
}
