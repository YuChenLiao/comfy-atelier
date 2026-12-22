import { useEffect, useRef, useState } from 'react'
import {
  ChevronRight,
  Download,
  MessageSquarePlus,
  Play,
  Save,
  Trash2,
} from 'lucide-react'
import type {
  WorkflowAuditDto,
  WorkflowListItemDto,
  WorkflowSurfaceDto,
  WorkflowUpdateInput,
} from '@atelier/shared'
import { api } from '../../api/client.js'
import { InlineConfirm, Switch } from '../../components/index.js'
import { WorkflowCloudSection } from './WorkflowCloudSection.js'

const SKILL_SKELETON = [
  '## 适用场景',
  '- 说明该工作流擅长的风格、主体与分辨率',
  '',
  '## 提示词约定',
  '- 推荐触发词 / 负面词建议',
  '',
  '## 推荐参数',
  '- 采样器 / 步数 / CFG / 宽高建议',
].join('\n')

interface WorkflowCardProps {
  item: WorkflowListItemDto
  saving: boolean
  audit: WorkflowAuditDto | null
  open: boolean
  detail?: WorkflowSurfaceDto
  workflowBundleCap?: boolean
  runninghubMode?: boolean
  onToggleOpen: () => void
  onEnabled: (next: boolean) => void
  onSave: (body: WorkflowUpdateInput) => void
  onRemovePreset: (name: string) => void
  onUseInChat: (workflowId: string) => void
  onDirectRun?: (workflowId: string, title?: string) => void
  onRemove: () => void
}

export function WorkflowCard({
  item,
  saving,
  audit,
  open,
  detail,
  workflowBundleCap = true,
  runninghubMode = false,
  onToggleOpen,
  onEnabled,
  onSave,
  onRemovePreset,
  onUseInChat,
  onDirectRun,
  onRemove,
}: WorkflowCardProps) {
  const [titleDraft, setTitleDraft] = useState(item.title)
  const [noteDraft, setNoteDraft] = useState(item.description)
  const [skillDraft, setSkillDraft] = useState(detail?.skill ?? '')
  const [rhWebappDraft, setRhWebappDraft] = useState(item.cloud?.webappId ?? '')
  const [rhWorkflowDraft, setRhWorkflowDraft] = useState(item.cloud?.workflowId ?? '')
  const [skillOpen, setSkillOpen] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)

  const syncedMetaRef = useRef({
    title: item.title,
    description: item.description,
    webappId: item.cloud?.webappId ?? '',
    workflowId: item.cloud?.workflowId ?? '',
  })
  useEffect(() => {
    const nextWebapp = item.cloud?.webappId ?? ''
    const nextWorkflow = item.cloud?.workflowId ?? ''
    if (
      syncedMetaRef.current.title === item.title
      && syncedMetaRef.current.description === item.description
      && syncedMetaRef.current.webappId === nextWebapp
      && syncedMetaRef.current.workflowId === nextWorkflow
    ) return
    syncedMetaRef.current = { title: item.title, description: item.description, webappId: nextWebapp, workflowId: nextWorkflow }
    setTitleDraft(item.title)
    setNoteDraft(item.description)
    setRhWebappDraft(nextWebapp)
    setRhWorkflowDraft(nextWorkflow)
  }, [item.title, item.description, item.cloud?.webappId, item.cloud?.workflowId])

  const syncedSkillRef = useRef<string | undefined>(detail?.skill)
  useEffect(() => {
    if (!detail) return
    if (syncedSkillRef.current === detail.skill) return
    syncedSkillRef.current = detail.skill
    setSkillDraft(detail.skill)
  }, [detail])

  const skillDirty = detail !== undefined && skillDraft !== detail.skill
  const rhDirty = rhWebappDraft.trim() !== (item.cloud?.webappId ?? '')
    || rhWorkflowDraft.trim() !== (item.cloud?.workflowId ?? '')
  const dirty = titleDraft !== item.title || noteDraft !== item.description || skillDirty || rhDirty

  const buildSaveBody = (): WorkflowUpdateInput => {
    const webappId = rhWebappDraft.trim()
    const workflowId = rhWorkflowDraft.trim()
    return {
      title: titleDraft.trim(),
      description: noteDraft.trim(),
      ...(skillDirty
        ? {
            skill: skillDraft,
            ...(detail?.skillHash ? { expectSkillHash: detail.skillHash } : {}),
          }
        : {}),
      ...(rhDirty
        ? {
            cloud: webappId === '' && workflowId === ''
              ? null
              : {
                  provider: 'runninghub' as const,
                  ...(webappId !== '' ? { webappId } : {}),
                  ...(workflowId !== '' ? { workflowId } : {}),
                },
          }
        : {}),
    }
  }

  const deadNodes = audit?.dead.find(r => r.workflowId === item.workflowId)?.missingNodes ?? []
  const degradedModels = audit?.degraded.find(r => r.workflowId === item.workflowId)?.missingModels ?? []
  const missing = item.missingModels ?? []

  const chips: string[] = []
  if ((item.imageSlots?.length ?? 0) > 0) chips.push('吃图')
  if (item.outputs.some(o => o.kind === 'video')) chips.push('视频')
  if (item.outputs.some(o => o.kind === 'audio')) chips.push('音频')

  const basics = detail?.inputs.filter(s => s.group === 'basic') ?? []
  const advanced = detail?.inputs.filter(s => s.group === 'advanced') ?? []

  return (
    <article
      className={`rounded-xl border transition ${
        item.enabled === false
          ? 'border-[var(--at-border)] bg-[var(--at-elevated)]/60 opacity-80'
          : 'border-[var(--at-border-strong)] bg-[var(--at-surface)]'
      }`}
    >
      <div className="flex items-start gap-2.5 px-2.5 py-2">
        <Switch
          checked={item.enabled !== false}
          disabled={saving}
          size="sm"
          className="mt-0.5"
          label={item.enabled === false ? `启用 ${item.title}` : `停用 ${item.title}`}
          onChange={onEnabled}
        />

        <div className="min-w-0 flex-1 cursor-pointer" onClick={onToggleOpen}>
          <div className="flex flex-wrap items-center gap-1">
            <span className="truncate text-xs font-medium text-[var(--at-ink)]" title={item.workflowId}>
              {item.title}
            </span>
            {item.enabled === false && (
              <span className="rounded bg-[var(--at-hover)] px-1.5 py-0.5 text-[10px] text-[var(--at-ink-muted)]">
                已停用
              </span>
            )}
            {item.hasSkill && (
              <span
                title={item.skillSummary ?? ''}
                className="rounded bg-[var(--at-accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--at-accent)]"
              >
                Skill
              </span>
            )}
            {chips.map(chip => (
              <span
                key={chip}
                className="rounded bg-[var(--at-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--at-ink-secondary)]"
              >
                {chip}
              </span>
            ))}
          </div>

          <div className="mt-0.5 flex items-center gap-1 truncate text-[10px] text-[var(--at-ink-muted)]">
            <span className="font-mono">{item.workflowId}</span>
            <span>·</span>
            <span>{item.inputCount} 槽位</span>
            <span>·</span>
            <span>{item.nodes} 节点</span>
            {item.description && <span className="truncate">· {item.description}</span>}
          </div>

          {missing.length > 0 && (
            <div className="mt-1 text-[10px] text-amber-600 dark:text-amber-300">
              缺模型：{missing.join('、')}
            </div>
          )}
          {deadNodes.length > 0 && (
            <div className="mt-1 text-[10px] text-rose-600 dark:text-rose-300">
              缺节点：{deadNodes.join('、')}
            </div>
          )}
          {degradedModels.length > 0 && missing.length === 0 && (
            <div className="mt-1 text-[10px] text-amber-600 dark:text-amber-300">
              体检缺模型：{degradedModels.join('、')}
            </div>
          )}
        </div>

        {onDirectRun && (
          <button
            type="button"
            disabled={saving}
            aria-label={`表单直出 ${item.title}`}
            title="表单直出（0 Token）"
            onClick={() => onDirectRun(item.workflowId, item.title)}
            className="rounded-md p-1 text-[var(--at-ink-muted)] hover:bg-[var(--at-accent-soft)] hover:text-[var(--at-accent)] disabled:opacity-45"
          >
            <Play className="h-3.5 w-3.5" />
          </button>
        )}
        <button
          type="button"
          aria-label={open ? '收起详情' : '展开详情'}
          onClick={onToggleOpen}
          className="rounded-md p-1 text-[var(--at-ink-muted)] hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)]"
        >
          <ChevronRight className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-90' : ''}`} />
        </button>
      </div>

      {open && (
        <div
          className="space-y-2.5 border-t border-[var(--at-border)] px-3 py-2.5 text-xs"
          onKeyDown={e => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
              e.preventDefault()
              if (!saving && dirty) onSave(buildSaveBody())
            }
          }}
        >
          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-[var(--at-ink-secondary)]">显示标题</span>
            <input
              type="text"
              value={titleDraft}
              disabled={saving}
              onChange={e => setTitleDraft(e.target.value)}
              className="w-full rounded-lg border border-[var(--at-border)] bg-[var(--at-canvas)] px-2.5 py-1.5 text-xs text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-[11px] font-medium text-[var(--at-ink-secondary)]">用途备注</span>
            <textarea
              rows={2}
              value={noteDraft}
              disabled={saving}
              placeholder="一句话说明此工作流适合画什么、有什么特点"
              onChange={e => setNoteDraft(e.target.value)}
              className="w-full rounded-lg border border-[var(--at-border)] bg-[var(--at-canvas)] px-2.5 py-1.5 text-xs text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
            />
          </label>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <button
                type="button"
                onClick={() => setSkillOpen(v => !v)}
                className="text-[11px] font-medium text-[var(--at-accent)] hover:underline"
              >
                {skillOpen ? '收起 Skill 说明' : (item.hasSkill ? '编辑 Skill 说明' : '添加 Skill 说明')}
              </button>
              {skillOpen && skillDraft.trim() === '' && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setSkillDraft(SKILL_SKELETON)}
                  className="text-[11px] text-[var(--at-ink-secondary)] hover:text-[var(--at-accent)]"
                >
                  插入骨架
                </button>
              )}
            </div>
            {skillOpen && (
              <textarea
                rows={5}
                value={skillDraft}
                disabled={saving || !detail}
                placeholder="填写提示词约定、避坑经验与推荐参数（保存为 <id>.skill.md）"
                onChange={e => setSkillDraft(e.target.value)}
                className="w-full rounded-lg border border-[var(--at-border)] bg-[var(--at-canvas)] px-2.5 py-1.5 font-mono text-[11px] text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
              />
            )}
          </div>

          {detail && (
            <div className="space-y-1.5 rounded-lg bg-[var(--at-elevated)] p-2">
              <div className="text-[11px] font-medium text-[var(--at-ink-secondary)]">识别到的输入槽位</div>
              {basics.length === 0 && advanced.length === 0 ? (
                <div className="text-[11px] text-[var(--at-ink-muted)]">无可变输入槽位</div>
              ) : (
                <ul className="space-y-1">
                  {basics.map(slot => (
                    <li key={slot.name} className="flex flex-wrap items-center gap-1 text-[10px]">
                      <span className="font-mono font-medium text-[var(--at-ink)]">{slot.name}</span>
                      <span className="rounded bg-[var(--at-surface)] px-1 py-0.5 text-[var(--at-ink-secondary)]">{slot.type}</span>
                      {slot.required && <span className="rounded bg-rose-500/15 px-1 py-0.5 text-rose-600 dark:text-rose-300">必填</span>}
                      {slot.default !== undefined && (
                        <span className="truncate text-[var(--at-ink-muted)]">默认 {String(slot.default)}</span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {advanced.length > 0 && (
                <div>
                  <button
                    type="button"
                    onClick={() => setAdvancedOpen(v => !v)}
                    className="text-[10px] text-[var(--at-accent)] hover:underline"
                  >
                    {advancedOpen ? '收起高级槽位' : `展开 ${advanced.length} 个高级槽位`}
                  </button>
                  {advancedOpen && (
                    <ul className="mt-1 space-y-1">
                      {advanced.map(slot => (
                        <li key={slot.name} className="flex flex-wrap items-center gap-1 text-[10px]">
                          <span className="font-mono text-[var(--at-ink-secondary)]">{slot.name}</span>
                          <span className="rounded bg-[var(--at-surface)] px-1 py-0.5 text-[var(--at-ink-muted)]">{slot.type}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          )}

          {(runninghubMode || Boolean(item.cloud)) && (
            <WorkflowCloudSection
              webappId={rhWebappDraft}
              workflowId={rhWorkflowDraft}
              disabled={saving}
              onWebappIdChange={setRhWebappDraft}
              onWorkflowIdChange={setRhWorkflowDraft}
            />
          )}

          {item.modelHint && (
            <div className="rounded-lg bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-300">
              {item.modelHint}
            </div>
          )}

          {item.presets.length > 0 && (
            <div className="space-y-1">
              <div className="text-[11px] font-medium text-[var(--at-ink-secondary)]">参数预设</div>
              <div className="flex flex-wrap gap-1">
                {item.presets.map(name => (
                  <span
                    key={name}
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border)] bg-[var(--at-elevated)] px-2 py-0.5 text-[10px]"
                  >
                    <span className="font-mono">{name}</span>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => onRemovePreset(name)}
                      className="text-[var(--at-ink-muted)] hover:text-rose-500"
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-[var(--at-border)] pt-2">
            {confirmDelete ? (
              <div className="flex w-full items-center justify-between gap-2">
                <span className="truncate text-[11px] text-rose-600 dark:text-rose-300">确认删除 {item.workflowId}？</span>
                <InlineConfirm
                  idleLabel=""
                  confirming
                  onConfirmingChange={next => setConfirmDelete(next)}
                  busy={saving}
                  onConfirm={onRemove}
                />
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onUseInChat(item.workflowId)}
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] px-2 py-1 text-[11px] font-medium text-[var(--at-accent)] hover:opacity-85"
                  >
                    <MessageSquarePlus className="h-3 w-3" />
                    加入对话
                  </button>
                  {onDirectRun && (
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => onDirectRun(item.workflowId, item.title)}
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2 py-1 text-[11px] font-medium text-[var(--at-ink)] hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)] disabled:opacity-45"
                    >
                      <Play className="h-3 w-3" />
                      表单直出
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={saving || !workflowBundleCap}
                    onClick={() => {
                      const link = document.createElement('a')
                      link.href = api.exportWorkflowBundleUrl(item.workflowId)
                      link.download = `${item.workflowId}.cwb.zip`
                      document.body.appendChild(link)
                      link.click()
                      link.remove()
                    }}
                    title="导出脱敏 .cwb.zip 分享包"
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border)] px-2 py-1 text-[11px] text-[var(--at-ink-secondary)] hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)] disabled:opacity-45"
                  >
                    <Download className="h-3 w-3" />
                    导出包
                  </button>
                  <button
                    type="button"
                    aria-label="删除工作流"
                    disabled={saving}
                    onClick={() => setConfirmDelete(true)}
                    className="rounded-md border border-[var(--at-border)] p-1 text-[var(--at-ink-muted)] hover:border-rose-500/35 hover:text-rose-500 disabled:opacity-45"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>

                <button
                  type="button"
                  disabled={saving || !dirty}
                  onClick={() => onSave(buildSaveBody())}
                  className="inline-flex items-center gap-1 rounded-md bg-[var(--at-accent)] px-2.5 py-1 text-[11px] font-medium text-[var(--at-accent-fg)] hover:bg-[var(--at-accent-hover)] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Save className="h-3 w-3" />
                  {saving ? '保存中…' : '保存'}
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </article>
  )
}
