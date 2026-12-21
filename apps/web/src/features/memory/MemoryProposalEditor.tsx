import { useId } from 'react'
import type {
  ApproveMemoryProposalInput,
  MaterialRole,
  MemoryProposalPayload,
} from '@atelier/shared'
import { MATERIAL_ROLE_LABELS } from '../materials/index.js'

export interface ProposalDraftState {
  content: string
  mode: 'append' | 'replace'
  referenceDescription: string
  name: string
  role: MaterialRole
  en: string
  taxonomyText: string
  tagsText: string
  prompt: string
  negativePrompt: string
  description: string
  adult: boolean
}

const ROLE_OPTIONS = Object.keys(MATERIAL_ROLE_LABELS) as MaterialRole[]

export function createDraftFromPayload(payload: MemoryProposalPayload): ProposalDraftState {
  if (payload.targetType === 'workflow_skill') {
    return {
      content: payload.content,
      mode: payload.mode,
      referenceDescription: '',
      name: '',
      role: 'character',
      en: '',
      taxonomyText: '',
      tagsText: '',
      prompt: '',
      negativePrompt: '',
      description: '',
      adult: false,
    }
  }
  if (payload.targetType === 'skill_reference') {
    return {
      content: payload.content,
      mode: 'append',
      referenceDescription: payload.referenceDescription,
      name: '',
      role: 'character',
      en: '',
      taxonomyText: '',
      tagsText: '',
      prompt: '',
      negativePrompt: '',
      description: '',
      adult: false,
    }
  }
  return {
    content: '',
    mode: 'append',
    referenceDescription: '',
    name: payload.name,
    role: payload.role,
    en: payload.en ?? '',
    taxonomyText: payload.taxonomy.join(' / '),
    tagsText: payload.tags.join(', '),
    prompt: payload.prompt,
    negativePrompt: payload.negativePrompt,
    description: payload.description,
    adult: Boolean(payload.adult),
  }
}

function parseDraftTaxonomy(taxonomyText: string): string[] {
  return taxonomyText
    .split(/[/,，、]/)
    .map(s => s.trim())
    .filter(Boolean)
    .slice(0, 2)
}

function parseDraftTags(tagsText: string): string[] {
  return tagsText
    .split(/[,，\n]/)
    .map(s => s.trim())
    .filter(Boolean)
    .slice(0, 16)
}

export function previewPayloadFromDraft(
  payload: MemoryProposalPayload,
  draft: ProposalDraftState,
): MemoryProposalPayload {
  if (payload.targetType === 'workflow_skill') {
    return { ...payload, mode: draft.mode, content: draft.content }
  }
  if (payload.targetType === 'skill_reference') {
    return { ...payload, referenceDescription: draft.referenceDescription, content: draft.content }
  }
  return {
    ...payload,
    name: draft.name,
    role: draft.role,
    en: draft.en.trim() || undefined,
    taxonomy: parseDraftTaxonomy(draft.taxonomyText),
    tags: parseDraftTags(draft.tagsText),
    prompt: draft.prompt,
    negativePrompt: draft.negativePrompt,
    description: draft.description,
    adult: draft.adult,
  }
}

export function buildApproveInputFromDraft(
  payload: MemoryProposalPayload,
  draft: ProposalDraftState,
  forceOverwrite?: boolean,
): ApproveMemoryProposalInput {
  if (payload.targetType === 'workflow_skill') {
    return {
      content: draft.content,
      mode: draft.mode,
      ...(forceOverwrite ? { forceOverwrite: true } : {}),
    }
  }
  if (payload.targetType === 'skill_reference') {
    return {
      content: draft.content,
      referenceDescription: draft.referenceDescription,
    }
  }
  return {
    name: draft.name,
    role: draft.role,
    en: draft.en,
    taxonomy: parseDraftTaxonomy(draft.taxonomyText),
    tags: parseDraftTags(draft.tagsText),
    prompt: draft.prompt,
    negativePrompt: draft.negativePrompt,
    description: draft.description,
    adult: draft.adult,
  }
}

interface MemoryProposalEditorProps {
  payload: MemoryProposalPayload
  draft: ProposalDraftState
  disabled?: boolean
  onChange: (next: ProposalDraftState) => void
}

export function MemoryProposalEditor({
  payload,
  draft,
  disabled,
  onChange,
}: MemoryProposalEditorProps) {
  const radioId = useId()
  const radioName = `wf-skill-mode-${radioId}`

  if (payload.targetType === 'workflow_skill') {
    return (
      <div className="space-y-2 rounded-lg border border-[var(--at-border)] bg-[var(--at-surface)] p-2.5 text-xs">
        <div className="flex items-center gap-3">
          <span className="text-[11px] font-medium text-[var(--at-ink-secondary)]">写入方式</span>
          <label className="inline-flex items-center gap-1 text-[11px] text-[var(--at-ink)]">
            <input
              type="radio"
              name={radioName}
              checked={draft.mode === 'append'}
              disabled={disabled}
              onChange={() => onChange({ ...draft, mode: 'append' })}
            />
            追加到末尾
          </label>
          <label className="inline-flex items-center gap-1 text-[11px] text-[var(--at-ink)]">
            <input
              type="radio"
              name={radioName}
              checked={draft.mode === 'replace'}
              disabled={disabled}
              onChange={() => onChange({ ...draft, mode: 'replace' })}
            />
            全量替换
          </label>
        </div>
        <textarea
          aria-label="编辑工作流经验内容"
          rows={6}
          value={draft.content}
          disabled={disabled}
          onChange={e => onChange({ ...draft, content: e.target.value })}
          className="w-full rounded-lg border border-[var(--at-border)] bg-[var(--at-canvas)] px-2.5 py-2 font-mono text-[11px] text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
        />
      </div>
    )
  }

  if (payload.targetType === 'skill_reference') {
    return (
      <div className="space-y-2 rounded-lg border border-[var(--at-border)] bg-[var(--at-surface)] p-2.5 text-xs">
        <label className="block space-y-1">
          <span className="text-[11px] font-medium text-[var(--at-ink-secondary)]">摘要说明</span>
          <input
            type="text"
            aria-label="编辑参考文档摘要"
            value={draft.referenceDescription}
            disabled={disabled}
            onChange={e => onChange({ ...draft, referenceDescription: e.target.value })}
            className="w-full rounded-lg border border-[var(--at-border)] bg-[var(--at-canvas)] px-2.5 py-1.5 text-xs text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
          />
        </label>
        <label className="block space-y-1">
          <span className="text-[11px] font-medium text-[var(--at-ink-secondary)]">文档正文（Markdown）</span>
          <textarea
            aria-label="编辑参考文档正文"
            rows={6}
            value={draft.content}
            disabled={disabled}
            onChange={e => onChange({ ...draft, content: e.target.value })}
            className="w-full rounded-lg border border-[var(--at-border)] bg-[var(--at-canvas)] px-2.5 py-2 font-mono text-[11px] text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
          />
        </label>
      </div>
    )
  }

  return (
    <div className="space-y-2 rounded-lg border border-[var(--at-border)] bg-[var(--at-surface)] p-2.5 text-xs">
      <div className="grid grid-cols-2 gap-2">
        <label className="space-y-1">
          <span className="text-[11px] font-medium text-[var(--at-ink-secondary)]">素材 / OC 名称</span>
          <input
            type="text"
            aria-label="编辑素材名称"
            value={draft.name}
            disabled={disabled}
            onChange={e => onChange({ ...draft, name: e.target.value })}
            className="w-full rounded-lg border border-[var(--at-border)] bg-[var(--at-canvas)] px-2 py-1 text-xs text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
          />
        </label>
        <label className="space-y-1">
          <span className="text-[11px] font-medium text-[var(--at-ink-secondary)]">分类角色</span>
          <select
            aria-label="编辑素材角色"
            value={draft.role}
            disabled={disabled}
            onChange={e => onChange({ ...draft, role: e.target.value as MaterialRole })}
            className="w-full rounded-lg border border-[var(--at-border)] bg-[var(--at-canvas)] px-2 py-1 text-xs text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
          >
            {ROLE_OPTIONS.map(r => (
              <option key={r} value={r}>{MATERIAL_ROLE_LABELS[r]}</option>
            ))}
          </select>
        </label>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <label className="space-y-1">
          <span className="text-[11px] font-medium text-[var(--at-ink-secondary)]">分类路径（/ 分隔）</span>
          <input
            type="text"
            aria-label="编辑分类路径"
            value={draft.taxonomyText}
            disabled={disabled}
            onChange={e => onChange({ ...draft, taxonomyText: e.target.value })}
            className="w-full rounded-lg border border-[var(--at-border)] bg-[var(--at-canvas)] px-2 py-1 text-xs text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
          />
        </label>
        <label className="space-y-1">
          <span className="text-[11px] font-medium text-[var(--at-ink-secondary)]">标签（逗号分隔）</span>
          <input
            type="text"
            aria-label="编辑标签"
            value={draft.tagsText}
            disabled={disabled}
            onChange={e => onChange({ ...draft, tagsText: e.target.value })}
            className="w-full rounded-lg border border-[var(--at-border)] bg-[var(--at-canvas)] px-2 py-1 text-xs text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
          />
        </label>
      </div>
      <label className="block space-y-1">
        <span className="text-[11px] font-medium text-[var(--at-ink-secondary)]">正向提示词</span>
        <textarea
          aria-label="编辑正向提示词"
          rows={3}
          value={draft.prompt}
          disabled={disabled}
          onChange={e => onChange({ ...draft, prompt: e.target.value })}
          className="w-full rounded-lg border border-[var(--at-border)] bg-[var(--at-canvas)] px-2 py-1.5 font-mono text-[11px] text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
        />
      </label>
      <label className="block space-y-1">
        <span className="text-[11px] font-medium text-[var(--at-ink-secondary)]">负向提示词</span>
        <textarea
          aria-label="编辑负向提示词"
          rows={2}
          value={draft.negativePrompt}
          disabled={disabled}
          onChange={e => onChange({ ...draft, negativePrompt: e.target.value })}
          className="w-full rounded-lg border border-[var(--at-border)] bg-[var(--at-canvas)] px-2 py-1.5 font-mono text-[11px] text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
        />
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label className="space-y-1">
          <span className="text-[11px] font-medium text-[var(--at-ink-secondary)]">英文名 / 术语（可选）</span>
          <input
            type="text"
            aria-label="编辑英文名"
            value={draft.en}
            disabled={disabled}
            onChange={e => onChange({ ...draft, en: e.target.value })}
            className="w-full rounded-lg border border-[var(--at-border)] bg-[var(--at-canvas)] px-2 py-1 font-mono text-xs text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
          />
        </label>
        <label className="flex items-end pb-1.5">
          <span className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--at-ink-secondary)]">
            <input
              type="checkbox"
              aria-label="标记为成人向"
              checked={draft.adult}
              disabled={disabled}
              onChange={e => onChange({ ...draft, adult: e.target.checked })}
              className="accent-[var(--at-accent)]"
            />
            标记为成人向
          </span>
        </label>
      </div>
      <label className="block space-y-1">
        <span className="text-[11px] font-medium text-[var(--at-ink-secondary)]">设定说明</span>
        <textarea
          aria-label="编辑设定说明"
          rows={2}
          value={draft.description}
          disabled={disabled}
          onChange={e => onChange({ ...draft, description: e.target.value })}
          className="w-full rounded-lg border border-[var(--at-border)] bg-[var(--at-canvas)] px-2 py-1.5 text-xs text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
        />
      </label>
    </div>
  )
}
