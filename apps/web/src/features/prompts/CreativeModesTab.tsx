import { useCallback, useEffect, useState } from 'react'
import { Check, Copy, Download, Eye, Pencil, Plus, Sparkles, Trash2 } from 'lucide-react'
import type { PromptConfigDto, PromptSkillDto } from '@atelier/shared'
import { api } from '../../api/client.js'
import { Banner, InlineConfirm, Switch } from '../../components/index.js'
import { CopySkillModal } from './CopySkillModal.js'
import { SkillEditorModal } from './SkillEditorModal.js'
import { SkillImportTrigger } from './SkillImportTrigger.js'

interface CreativeModesTabProps {
  onMutated?: () => void
  onDefaultModeApplied?: (modeId: string) => void
  onStartModeCreator?: () => void
}

export function CreativeModesTab({
  onMutated,
  onDefaultModeApplied,
  onStartModeCreator,
}: CreativeModesTabProps) {
  const [config, setConfig] = useState<PromptConfigDto | null>(null)
  const [modes, setModes] = useState<PromptSkillDto[]>([])
  const [allSkillIds, setAllSkillIds] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(true)
  const [policySaving, setPolicySaving] = useState(false)
  const [busyId, setBusyId] = useState('')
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
      setAllSkillIds(new Set(allRes.skills.map(s => s.id)))
      setModes(allRes.skills.filter(s => s.kind === 'mode' && !s.hidden))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  const handleTogglePicker = async (next: boolean): Promise<void> => {
    setPolicySaving(true)
    setError('')
    setNotice('')
    try {
      const updated = await api.updatePromptConfig({ showModePicker: next })
      setConfig(updated)
      onDefaultModeApplied?.(updated.effectiveDefaultModeId)
      onMutated?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setPolicySaving(false)
    }
  }

  const handleSetDefault = async (modeId: string): Promise<void> => {
    if (!config || !config.showModePicker || policySaving) return
    if (config.effectiveDefaultModeId === modeId) return
    setPolicySaving(true)
    setError('')
    setNotice('')
    try {
      const updated = await api.updatePromptConfig({ defaultModeId: modeId })
      setConfig(updated)
      onDefaultModeApplied?.(updated.effectiveDefaultModeId)
      onMutated?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setPolicySaving(false)
    }
  }

  const handleDelete = async (mode: PromptSkillDto): Promise<void> => {
    setBusyId(mode.id)
    setError('')
    setNotice('')
    try {
      const res = await api.deleteSkill(mode.id)
      await reload()
      setNotice(res.resetDefaultMode ? `已删除「${mode.name}」，默认模式已回退为自由创作` : `已删除自定义模式：${mode.name}`)
      if (res.resetDefaultMode) onDefaultModeApplied?.('free')
      onMutated?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyId('')
    }
  }

  if (loading && !config) {
    return <div className="py-8 text-center text-xs text-[var(--at-ink-muted)]">正在加载创作模式…</div>
  }

  const showPicker = config?.showModePicker ?? true
  const effectiveDefault = config?.effectiveDefaultModeId ?? 'free'

  const renderGroup = (trust: 'system' | 'user', heading: string) => {
    const group = modes.filter(m => m.trust === trust)
    return (
      <section key={trust} className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <h3 className="text-[11px] font-semibold text-[var(--at-ink-secondary)]">{heading}</h3>
          {trust === 'user' && (
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              <SkillImportTrigger
                defaultKind="mode"
                label="导入模式"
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
                className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2 py-0.5 text-[11px] text-[var(--at-ink)] hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)]"
              >
                <Plus className="h-3 w-3" />
                手动新建模式
              </button>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {group.map(mode => {
            const isDefault = mode.id === effectiveDefault
            const selectDisabled = isDefault || !showPicker || policySaving
            return (
              <div
                key={mode.id}
                className={`flex flex-col justify-between rounded-xl border transition ${
                  isDefault
                    ? 'border-[var(--at-accent-border)] bg-[var(--at-accent-soft)]/50'
                    : 'border-[var(--at-border)] bg-[var(--at-elevated)]'
                }`}
              >
                <button
                  type="button"
                  disabled={selectDisabled}
                  aria-pressed={isDefault}
                  onClick={() => void handleSetDefault(mode.id)}
                  title={isDefault ? '当前默认模式' : showPicker ? '点击设为默认模式' : '请先开启模式选择器'}
                  className="flex-1 p-3 text-left disabled:cursor-default"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold text-[var(--at-ink)]">{mode.name}</span>
                    <span className="rounded bg-[var(--at-surface)] px-1.5 py-0.5 text-[10px] text-[var(--at-ink-muted)]">
                      {trust === 'system' ? '内置' : '自定义'}
                    </span>
                    {mode.references.length > 0 && (
                      <span className="rounded bg-[var(--at-accent-soft)] px-1.5 py-0.5 text-[10px] text-[var(--at-accent)]">
                        {mode.references.length} 篇参考
                      </span>
                    )}
                    {isDefault && (
                      <span className="inline-flex items-center gap-0.5 rounded-full bg-[var(--at-accent)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--at-accent-fg)]">
                        <Check className="h-2.5 w-2.5" />
                        {showPicker ? '默认' : '回退默认'}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-[var(--at-ink-secondary)]">
                    {mode.description || '暂无简介'}
                  </p>
                  <code className="mt-1.5 inline-block font-mono text-[10px] text-[var(--at-ink-muted)]">
                    {mode.id}
                  </code>
                </button>

                <div className="flex items-center gap-1.5 border-t border-[var(--at-border)]/70 px-3 py-1.5">
                  {trust === 'system' ? (
                    <button
                      type="button"
                      onClick={() => setEditorState({ open: true, skill: mode, readOnly: true })}
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2 py-0.5 text-[10px] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]"
                    >
                      <Eye className="h-3 w-3" />
                      查看
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setEditorState({ open: true, skill: mode, readOnly: false })}
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2 py-0.5 text-[10px] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]"
                    >
                      <Pencil className="h-3 w-3" />
                      编辑
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setCopySource(mode)}
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2 py-0.5 text-[10px] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]"
                  >
                    <Copy className="h-3 w-3" />
                    复制
                  </button>
                  <a
                    href={api.exportSkillUrl(mode.id, mode.references.length > 0 ? 'zip' : 'md')}
                    download
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2 py-0.5 text-[10px] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]"
                  >
                    <Download className="h-3 w-3" />
                    导出
                  </a>
                  {trust === 'user' && (
                    <InlineConfirm
                      idleLabel="删除"
                      idleIcon={<Trash2 className="h-3 w-3" />}
                      busy={busyId === mode.id}
                      onConfirm={() => handleDelete(mode)}
                    />
                  )}
                </div>
              </div>
            )
          })}

          {trust === 'user' && onStartModeCreator && (
            <button
              type="button"
              disabled={!showPicker || policySaving}
              onClick={onStartModeCreator}
              title={showPicker ? '开启新会话，与 AI 共创自定义创作模式' : '开启上方模式选择器后可用'}
              className="flex min-h-[108px] flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-[var(--at-border-strong)] bg-[var(--at-surface)] p-4 text-center transition hover:border-[var(--at-accent-border)] hover:bg-[var(--at-accent-soft)]/40 hover:text-[var(--at-accent)] disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Sparkles className="h-4 w-4 text-[var(--at-accent)]" />
              <span className="text-xs font-medium">+ 通过对话创建新模式</span>
              <span className="text-[10px] text-[var(--at-ink-muted)]">
                开启向导会话，把你的画风与 SOP 聊成专属模式
              </span>
            </button>
          )}
        </div>
      </section>
    )
  }

  return (
    <div className="space-y-4 text-xs">
      <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-3.5 py-2.5">
        <div className="min-w-0">
          <div className="font-semibold text-[var(--at-ink)]">在新建会话显示模式选择器</div>
          <div className="mt-0.5 text-[11px] text-[var(--at-ink-muted)]">
            仅空白会话可切换创作模式，发出首条消息后自动锁定以保护 Prefix Cache 与上下文一致性
          </div>
        </div>
        <Switch
          checked={showPicker}
          disabled={policySaving}
          label="在新建会话显示模式选择器"
          onChange={next => void handleTogglePicker(next)}
        />
      </div>

      {notice && <Banner tone="success" message={notice} onDismiss={() => setNotice('')} />}
      {error && <Banner tone="error" message={error} onDismiss={() => setError('')} />}

      {renderGroup('system', '内置模式')}
      {renderGroup('user', '自定义模式')}

      {editorState.open && (
        <SkillEditorModal
          kind="mode"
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
