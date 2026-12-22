import { useCallback, useEffect, useMemo, useState } from 'react'
import { Check, ChevronDown, ChevronRight, Copy, Download, Eye, Pencil, Plus, Trash2 } from 'lucide-react'
import type { PromptConfigDto, PromptSkillDto, SkillActivation } from '@atelier/shared'
import { api } from '../../api/client.js'
import { Banner, InlineConfirm } from '../../components/index.js'
import { CopySkillModal } from './CopySkillModal.js'
import { SkillEditorModal } from './SkillEditorModal.js'
import { SkillImportTrigger } from './SkillImportTrigger.js'

const PINNED_SOFT_BUDGET = 2400

const PERSONA_PRESETS: Array<{ label: string; text: string }> = [
  {
    label: '简洁干练画师',
    text: '回复简洁直接，少解释流程，优先根据描述直接选定合适工作流并出图；每次只给 1～2 条最关键的微调建议。',
  },
  {
    label: '日系二次元向导',
    text: '默认以中文沟通、英文/Danbooru 提示词出图；审美偏向日系清透赛璐璐与电影感光影，人物默认竖屏构图。',
  },
  {
    label: '严谨艺术总监',
    text: '先简要确认画面构图、主光源与色板思路再出图；出图后主动指出解剖、构图与光影的优缺点并给出可执行参数调整。',
  },
]

interface PromptsAndSkillsTabProps {
  onMutated?: () => void
}

export function PromptsAndSkillsTab({ onMutated }: PromptsAndSkillsTabProps) {
  const [config, setConfig] = useState<PromptConfigDto | null>(null)
  const [skills, setSkills] = useState<PromptSkillDto[]>([])
  const [allSkillIds, setAllSkillIds] = useState<Set<string>>(new Set())
  const [systemPrompt, setSystemPrompt] = useState('')
  const [showL0, setShowL0] = useState(false)
  const [loading, setLoading] = useState(true)
  const [savingL1, setSavingL1] = useState(false)
  const [savingThinkingLang, setSavingThinkingLang] = useState(false)
  const [busySkillId, setBusySkillId] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  const [editorState, setEditorState] = useState<{
    open: boolean
    skill: PromptSkillDto | null
    readOnly: boolean
  }>({ open: false, skill: null, readOnly: false })
  const [copySource, setCopySource] = useState<PromptSkillDto | null>(null)

  const reload = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [cfgRes, allRes] = await Promise.all([api.getPromptConfig(), api.listSkills()])
      setConfig(cfgRes)
      setSystemPrompt(cfgRes.systemPrompt)
      setAllSkillIds(new Set(allRes.skills.map(s => s.id)))
      setSkills(allRes.skills.filter(s => s.kind === 'general'))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  const pinnedChars = useMemo(
    () => skills.filter(s => s.activation === 'pinned').reduce((acc, s) => acc + s.body.length, 0),
    [skills],
  )
  const l1Dirty = config !== null && systemPrompt !== config.systemPrompt

  const saveL1 = async (): Promise<void> => {
    setSavingL1(true)
    setError('')
    setNotice('')
    try {
      const updated = await api.updatePromptConfig({ systemPrompt })
      setConfig(updated)
      setNotice('全局系统提示词（L1）已保存，下一回合即生效')
      onMutated?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSavingL1(false)
    }
  }

  const toggleChineseThinking = async (next: boolean): Promise<void> => {
    setSavingThinkingLang(true)
    setError('')
    setNotice('')
    try {
      const updated = await api.updatePromptConfig({ enforceChineseThinking: next })
      setConfig(updated)
      setNotice(next ? '已开启思考链简体中文约束，下一回合即生效' : '已关闭思考链简体中文约束，下一回合即生效')
      onMutated?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSavingThinkingLang(false)
    }
  }

  const handleActivationChange = async (skill: PromptSkillDto, next: SkillActivation): Promise<void> => {
    if (skill.activation === next) return
    setBusySkillId(skill.id)
    setError('')
    setNotice('')
    try {
      const updated = await api.updateSkill(skill.id, { activation: next })
      setSkills(prev => prev.map(s => (s.id === updated.id ? updated : s)))
      onMutated?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusySkillId('')
    }
  }

  const handleDelete = async (skill: PromptSkillDto): Promise<void> => {
    setBusySkillId(skill.id)
    setError('')
    try {
      await api.deleteSkill(skill.id)
      await reload()
      setNotice(`已删除通用技能：${skill.name}`)
      onMutated?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusySkillId('')
    }
  }

  if (loading && !config) {
    return <div className="py-8 text-center text-xs text-[var(--at-ink-muted)]">正在加载提示词与技能配置…</div>
  }

  return (
    <div className="space-y-4 text-xs">
      {notice && <Banner tone="success" message={notice} onDismiss={() => setNotice('')} />}
      {error && <Banner tone="error" message={error} onDismiss={() => setError('')} />}

      {/* L0 Read-only preview */}
      <section className="rounded-xl border border-[var(--at-border)] bg-[var(--at-elevated)]/60 p-3">
        <button
          type="button"
          onClick={() => setShowL0(v => !v)}
          className="flex w-full items-center justify-between text-left"
        >
          <div className="flex items-center gap-1.5">
            {showL0 ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            <span className="font-semibold text-[var(--at-ink)]">L0 底层原则（内置只读）</span>
            <span className="rounded bg-[var(--at-surface)] px-1.5 py-0.5 text-[10px] text-[var(--at-ink-muted)]">
              调度铁律 + 跨模型元方法论
            </span>
          </div>
          <span className="text-[10px] text-[var(--at-ink-muted)]">{showL0 ? '收起' : '展开查看'}</span>
        </button>
        {showL0 && config && (
          <pre className="mt-2.5 max-h-48 overflow-y-auto whitespace-pre-wrap rounded-lg border border-[var(--at-border)] bg-[var(--at-surface)] p-2.5 font-mono text-[10px] leading-relaxed text-[var(--at-ink-secondary)]">
            {config.corePrinciplesPreview}
          </pre>
        )}
      </section>

      {/* L1 Global System Prompt */}
      <section className="space-y-2 rounded-xl border border-[var(--at-border-strong)] bg-[var(--at-surface)] p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="font-semibold text-[var(--at-ink)]">L1 画室系统提示词（全局人设与偏好）</div>
            <div className="mt-0.5 text-[10px] text-[var(--at-ink-muted)]">
              定义 AI 的语气、画风默认倾向与沟通习惯；仅覆写风格，不突破 L0 异步调度与安全护栏
            </div>
          </div>
          <span className="font-mono text-[10px] text-[var(--at-ink-muted)]">
            {systemPrompt.length} 字 · 约 {Math.ceil(systemPrompt.length * 0.7)} tok
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[10px] text-[var(--at-ink-muted)]">快捷填入：</span>
          {PERSONA_PRESETS.map(p => (
            <button
              key={p.label}
              type="button"
              onClick={() => setSystemPrompt(p.text)}
              className="rounded-md border border-[var(--at-border)] bg-[var(--at-elevated)] px-2 py-0.5 text-[10px] text-[var(--at-ink-secondary)] hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)]"
            >
              {p.label}
            </button>
          ))}
        </div>

        <textarea
          rows={4}
          aria-label="全局系统提示词"
          value={systemPrompt}
          onChange={e => setSystemPrompt(e.target.value)}
          placeholder="留空则使用默认画室风格。建议 ≤ 500 字，例如：中文交流、英文出词、默认竖屏 1024×1536、少追问直接出图…"
          className="at-input py-2 leading-relaxed"
        />

        <div className="flex items-center justify-between gap-2">
          <span className="text-[10px] text-[var(--at-ink-muted)]">
            {systemPrompt.length > 800 ? '提示：L1 较长，建议将具体技法沉淀到下方 L2 通用技能（按需加载）' : '固定位于 Prefix Cache 前部，建议保持精炼稳定'}
          </span>
          <button
            type="button"
            disabled={savingL1 || savingThinkingLang || !l1Dirty}
            onClick={() => void saveL1()}
            className="inline-flex items-center gap-1 rounded-lg bg-[var(--at-accent)] px-3 py-1 text-[11px] font-medium text-[var(--at-accent-fg)] hover:bg-[var(--at-accent-hover)] disabled:opacity-45"
          >
            <Check className="h-3 w-3" />
            {savingL1 ? '保存中…' : '保存系统提示词'}
          </button>
        </div>

        <label
          className={`mt-2 flex items-start gap-2 rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] px-2.5 py-2 ${
            savingThinkingLang || savingL1 || !config ? 'cursor-not-allowed opacity-55' : 'cursor-pointer'
          }`}
        >
          <input
            type="checkbox"
            aria-label="强制思考链使用简体中文"
            checked={config?.enforceChineseThinking ?? true}
            disabled={savingThinkingLang || savingL1 || !config}
            onChange={e => void toggleChineseThinking(e.target.checked)}
            className="mt-0.5 h-3.5 w-3.5 rounded accent-[var(--at-accent)]"
          />
          <span className="space-y-0.5">
            <span className="block font-medium text-[var(--at-ink)]">强制思考链使用简体中文</span>
            <span className="block text-[10px] text-[var(--at-ink-muted)]">
              在四层系统提示词末尾追加静态中文思考锚点（不破坏 KV Cache），约束 Gemini 4 / DeepSeek 4 的内部推理过程与最终回复一致使用中文（保留工具名与英文生图词）
            </span>
          </span>
        </label>
      </section>

      {/* L2 General Skills */}
      <section className="space-y-2.5 rounded-xl border border-[var(--at-border-strong)] bg-[var(--at-surface)] p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="font-semibold text-[var(--at-ink)]">L2 通用创作技能（跨题材 SOP）</div>
            <div className="mt-0.5 text-[10px] text-[var(--at-ink-muted)]">
              「按需」仅占一行目录索引，模型自动读取或由你在输入框键入 <code className="font-mono">/skill-id</code> 触发
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            <SkillImportTrigger
              defaultKind="general"
              label="导入"
              onImported={res => {
                void reload()
                onMutated?.()
                const refHint = res.importedReferences > 0 ? `（含 ${res.importedReferences} 篇参考文档）` : ''
                setNotice(`${res.replaced ? '已覆盖导入' : '已导入'}「${res.skill.name}」${refHint}`)
              }}
              onError={msg => setError(msg)}
            />
            <button
              type="button"
              onClick={() => setEditorState({ open: true, skill: null, readOnly: false })}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[var(--at-accent)] px-2.5 py-1 text-[11px] font-medium text-[var(--at-accent-fg)] hover:bg-[var(--at-accent-hover)]"
            >
              <Plus className="h-3 w-3" />
              新建通用技能
            </button>
          </div>
        </div>

        {pinnedChars > PINNED_SOFT_BUDGET && (
          <Banner
            tone="warning"
            message={`当前常驻技能总计 ${pinnedChars} 字（建议 ≤ ${PINNED_SOFT_BUDGET} 字），可将低频技能切换为「按需」以减少每轮上下文开销。`}
          />
        )}

        <div className="space-y-2">
          {skills.map(skill => (
            <div
              key={skill.id}
              className="space-y-2 rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] p-2.5"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-[var(--at-ink)]">{skill.name}</span>
                    <code className="rounded bg-[var(--at-surface)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--at-ink-muted)]">
                      /{skill.id}
                    </code>
                    <span className="rounded bg-[var(--at-surface)] px-1.5 py-0.5 text-[10px] text-[var(--at-ink-secondary)]">
                      {skill.trust === 'system' ? '内置' : '自定义'}
                    </span>
                    {skill.references.length > 0 && (
                      <span className="rounded bg-[var(--at-accent-soft)] px-1.5 py-0.5 text-[10px] text-[var(--at-accent)]">
                        {skill.references.length} 篇参考
                      </span>
                    )}
                  </div>
                  {skill.description && (
                    <div className="mt-0.5 text-[11px] text-[var(--at-ink-muted)]">{skill.description}</div>
                  )}
                </div>

                <div className="inline-flex shrink-0 overflow-hidden rounded-md border border-[var(--at-border-strong)] bg-[var(--at-surface)]">
                  {([
                    ['off', '关闭'],
                    ['on_demand', '按需'],
                    ['pinned', '常驻'],
                  ] as const).map(([act, label]) => (
                    <button
                      key={act}
                      type="button"
                      disabled={busySkillId === skill.id}
                      onClick={() => void handleActivationChange(skill, act)}
                      className={`px-2 py-0.5 text-[10px] font-medium transition ${
                        skill.activation === act
                          ? 'bg-[var(--at-accent-soft)] text-[var(--at-accent)]'
                          : 'text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {skill.trust === 'system' ? (
                  <button
                    type="button"
                    onClick={() => setEditorState({ open: true, skill, readOnly: true })}
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2 py-0.5 text-[10px] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]"
                  >
                    <Eye className="h-3 w-3" />
                    查看
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setEditorState({ open: true, skill, readOnly: false })}
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2 py-0.5 text-[10px] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]"
                  >
                    <Pencil className="h-3 w-3" />
                    编辑
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setCopySource(skill)}
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2 py-0.5 text-[10px] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]"
                >
                  <Copy className="h-3 w-3" />
                  复制
                </button>
                <a
                  href={api.exportSkillUrl(skill.id, skill.references.length > 0 ? 'zip' : 'md')}
                  download
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2 py-0.5 text-[10px] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]"
                >
                  <Download className="h-3 w-3" />
                  导出
                </a>
                {skill.trust === 'user' && (
                  <InlineConfirm
                    idleLabel="删除"
                    idleIcon={<Trash2 className="h-3 w-3" />}
                    busy={busySkillId === skill.id}
                    onConfirm={() => handleDelete(skill)}
                  />
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      {editorState.open && (
        <SkillEditorModal
          kind="general"
          skill={editorState.skill}
          readOnly={editorState.readOnly}
          onClose={() => setEditorState({ open: false, skill: null, readOnly: false })}
          onSaved={() => {
            void reload()
            onMutated?.()
          }}
          onRequestDuplicate={target => setCopySource(target)}
        />
      )}

      {copySource && (
        <CopySkillModal
          source={copySource}
          existingIds={allSkillIds}
          onClose={() => setCopySource(null)}
          onCopied={() => {
            void reload()
            onMutated?.()
          }}
        />
      )}
    </div>
  )
}
