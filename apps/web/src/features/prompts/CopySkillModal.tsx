import { useState } from 'react'
import { Copy } from 'lucide-react'
import type { PromptSkillDto } from '@atelier/shared'
import { api } from '../../api/client.js'
import { Banner, Modal, ModalHeader } from '../../components/index.js'

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,47}$/

interface CopySkillModalProps {
  source: PromptSkillDto
  existingIds: ReadonlySet<string>
  onClose: () => void
  onCopied: (created: PromptSkillDto) => void
}

export function CopySkillModal({
  source,
  existingIds,
  onClose,
  onCopied,
}: CopySkillModalProps) {
  const suggestedId = `${source.id}-custom`.slice(0, 48)
  const [newId, setNewId] = useState(existingIds.has(suggestedId) ? `${source.id}-2`.slice(0, 48) : suggestedId)
  const [newName, setNewName] = useState(`${source.name} (自定义)`)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const trimmedId = newId.trim().toLowerCase()
  const blocker = !trimmedId
    ? '请输入新 ID'
    : !SLUG_RE.test(trimmedId)
      ? 'ID 仅支持小写字母、数字和连字符，且须以字母或数字开头'
      : existingIds.has(trimmedId)
        ? `ID「${trimmedId}」已被占用`
        : ''

  const handleConfirm = async (): Promise<void> => {
    if (blocker) return
    setSaving(true)
    setError('')
    try {
      const created = await api.duplicateSkill(source.id, {
        id: trimmedId,
        name: newName.trim() || undefined,
      })
      onCopied(created)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal ariaLabel={`复制：${source.name}`} onClose={onClose} size="md" panelClassName="text-xs">
      <ModalHeader
        title={`复制 · ${source.name}`}
        icon={<Copy className="h-4 w-4 text-[var(--at-accent)]" />}
        subtitle="将完整复制正文与简介到自定义列表，之后可自由编辑"
        onClose={onClose}
      />

      <div className="space-y-3 p-4">
        <label className="block space-y-1">
          <span className="text-[var(--at-ink-secondary)]">新 ID（slug）*</span>
          <input
            value={newId}
            autoFocus
            spellCheck={false}
            onChange={e => setNewId(e.target.value)}
            placeholder="my-custom-mode"
            className="at-input py-2 font-mono"
          />
        </label>

        <label className="block space-y-1">
          <span className="text-[var(--at-ink-secondary)]">显示名称</span>
          <input
            value={newName}
            onChange={e => setNewName(e.target.value)}
            placeholder="自定义名称"
            className="at-input py-2"
          />
        </label>

        {(error || blocker) && <Banner tone="error" message={error || blocker} />}
      </div>

      <div className="flex justify-end gap-2 border-t border-[var(--at-border)] px-4 py-3">
        <button
          type="button"
          disabled={saving}
          onClick={onClose}
          className="rounded-lg border border-[var(--at-border-strong)] px-3 py-1.5 text-[var(--at-ink-secondary)] hover:bg-[var(--at-hover)]"
        >
          取消
        </button>
        <button
          type="button"
          disabled={saving || Boolean(blocker)}
          onClick={() => void handleConfirm()}
          className="rounded-lg bg-[var(--at-accent)] px-3.5 py-1.5 font-semibold text-[var(--at-accent-fg)] hover:bg-[var(--at-accent-hover)] disabled:opacity-45"
        >
          {saving ? '创建中…' : '创建副本'}
        </button>
      </div>
    </Modal>
  )
}
