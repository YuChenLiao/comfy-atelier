import { useState } from 'react'
import { Check, Eye } from 'lucide-react'
import type { PromptSkillDto, SkillActivation, SkillKind, SkillReferenceDto } from '@atelier/shared'
import { api } from '../../api/client.js'
import { Banner, Modal, ModalHeader } from '../../components/index.js'
import { SkillReferencesEditor } from './SkillReferencesEditor.js'

interface SkillEditorModalProps {
  kind: SkillKind
  skill?: PromptSkillDto | null
  readOnly?: boolean
  onClose: () => void
  onSaved?: (saved: PromptSkillDto) => void
  onRequestDuplicate?: (skill: PromptSkillDto) => void
}

export function SkillEditorModal({
  kind,
  skill,
  readOnly = false,
  onClose,
  onSaved,
  onRequestDuplicate,
}: SkillEditorModalProps) {
  const isEdit = Boolean(skill)
  const [id, setId] = useState(skill?.id ?? '')
  const [name, setName] = useState(skill?.name ?? '')
  const [description, setDescription] = useState(skill?.description ?? '')
  const [body, setBody] = useState(skill?.body ?? '')
  const [activation, setActivation] = useState<SkillActivation>(
    skill?.activation ?? (kind === 'mode' ? 'pinned' : 'on_demand'),
  )
  const [references, setReferences] = useState<SkillReferenceDto[]>(skill?.references ?? [])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const kindLabel = kind === 'mode' ? '创作模式' : '通用技能'
  const title = readOnly
    ? `查看内置${kindLabel}：${skill?.name ?? ''}`
    : isEdit
      ? `编辑自定义${kindLabel}`
      : `新建自定义${kindLabel}`

  const handleSave = async (): Promise<void> => {
    setError('')
    setSaving(true)
    try {
      const saved = isEdit && skill
        ? await api.updateSkill(skill.id, {
            name: name.trim(),
            description: description.trim(),
            body: body.trim(),
            references,
            ...(kind === 'general' ? { activation } : {}),
          })
        : await api.createSkill({
            ...(id.trim() ? { id: id.trim().toLowerCase() } : {}),
            kind,
            name: name.trim(),
            description: description.trim(),
            body: body.trim(),
            references,
            ...(kind === 'general' ? { activation } : {}),
          })
      onSaved?.(saved)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      ariaLabel={title}
      onClose={onClose}
      closeOnBackdrop={readOnly}
      size="xl"
      panelClassName="max-h-[88vh] text-xs"
    >
      <ModalHeader
        title={title}
        icon={readOnly ? <Eye className="h-4 w-4 text-[var(--at-accent)]" /> : undefined}
        subtitle={readOnly && skill ? `ID: ${skill.id} · 内置只读模板，可复制为自定义副本后编辑` : undefined}
        onClose={onClose}
      />

      <div className="flex-1 space-y-3 overflow-y-auto p-4">
        {readOnly && skill ? (
          <>
            {skill.description && (
              <p className="rounded-lg bg-[var(--at-elevated)] px-3 py-2 text-[11px] leading-relaxed text-[var(--at-ink-secondary)]">
                {skill.description}
              </p>
            )}
            <pre className="whitespace-pre-wrap rounded-xl border border-[var(--at-border)] bg-[var(--at-elevated)] p-3 font-mono text-[11px] leading-relaxed text-[var(--at-ink)]">
              {skill.body}
            </pre>
            <SkillReferencesEditor references={skill.references} readOnly />
          </>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2.5">
              <label className="block space-y-1">
                <span className="text-[var(--at-ink-secondary)]">显示名称 *</span>
                <input
                  value={name}
                  onChange={e => setName(e.target.value)}
                  placeholder={kind === 'mode' ? '例如：赛璐璐水彩插画' : '例如：我的角色一致性清单'}
                  className="at-input py-2"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[var(--at-ink-secondary)]">
                  ID（slug{isEdit ? ' · 创建后不可改' : ' · 留空自动生成'}）
                </span>
                <input
                  value={id}
                  disabled={isEdit}
                  onChange={e => setId(e.target.value)}
                  placeholder="例如：cel-watercolor"
                  className="at-input py-2 font-mono disabled:opacity-60"
                />
              </label>
            </div>

            <label className="block space-y-1">
              <span className="text-[var(--at-ink-secondary)]">一句话简介（用于列表识别与按需检索触发）</span>
              <input
                value={description}
                onChange={e => setDescription(e.target.value)}
                placeholder="简洁说明适用场景与核心特点（≤ 240 字）"
                className="at-input py-2"
              />
            </label>

            {kind === 'general' && (
              <div className="space-y-1">
                <span className="text-[var(--at-ink-secondary)]">生效方式</span>
                <div className="inline-flex overflow-hidden rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)]">
                  {([
                    ['off', '关闭'],
                    ['on_demand', '按需索引（推荐）'],
                    ['pinned', '常驻注入'],
                  ] as const).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setActivation(val)}
                      className={`px-3 py-1.5 text-[11px] font-medium transition ${
                        activation === val
                          ? 'bg-[var(--at-accent-soft)] text-[var(--at-accent)]'
                          : 'text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <label className="block space-y-1">
              <span className="flex items-center justify-between text-[var(--at-ink-secondary)]">
                <span>指令正文（Markdown）*</span>
                <span className="font-mono text-[10px] text-[var(--at-ink-muted)]">{body.length} / 16000</span>
              </span>
              <textarea
                rows={10}
                value={body}
                onChange={e => setBody(e.target.value)}
                placeholder="填写该技能或模式的具体规则、提示词分层、出图策略与避坑要点…"
                className="at-input py-2 font-mono leading-relaxed"
              />
            </label>

            <SkillReferencesEditor references={references} onChange={setReferences} />
          </>
        )}

        {error && <Banner tone="error" message={error} />}
      </div>

      <div className="flex justify-end gap-2 border-t border-[var(--at-border)] px-4 py-3">
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg border border-[var(--at-border-strong)] px-3.5 py-1.5 text-[var(--at-ink-secondary)] hover:bg-[var(--at-hover)]"
        >
          {readOnly ? '关闭' : '取消'}
        </button>
        {readOnly && skill && onRequestDuplicate ? (
          <button
            type="button"
            onClick={() => {
              onClose()
              onRequestDuplicate(skill)
            }}
            className="rounded-lg bg-[var(--at-accent)] px-3.5 py-1.5 font-semibold text-[var(--at-accent-fg)] hover:bg-[var(--at-accent-hover)]"
          >
            复制为自定义副本
          </button>
        ) : !readOnly ? (
          <button
            type="button"
            disabled={saving || !name.trim() || !body.trim()}
            onClick={() => void handleSave()}
            className="inline-flex items-center gap-1 rounded-lg bg-[var(--at-accent)] px-4 py-1.5 font-semibold text-[var(--at-accent-fg)] hover:bg-[var(--at-accent-hover)] disabled:opacity-45"
          >
            <Check className="h-3.5 w-3.5" />
            {saving ? '保存中…' : '保存'}
          </button>
        ) : null}
      </div>
    </Modal>
  )
}
