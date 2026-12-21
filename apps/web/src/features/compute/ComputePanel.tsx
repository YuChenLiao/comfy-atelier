import { useCallback, useEffect, useState } from 'react'
import {
  Check,
  Cloud,
  Copy,
  Cpu,
  Maximize2,
  Minimize2,
  Pencil,
  PlugZap,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react'
import type {
  CloudProfileDto,
  CloudProfilesStateDto,
  CloudProviderId,
  CloudTestResultDto,
  ReactiveFollowupMode,
  RunConfigDto,
  RunConfigUpdateInput,
} from '@atelier/shared'
import { api } from '../../api/client.js'
import { authSummaryLabel, providerLabel } from './cloud-presets.js'
import { CloudProfileModal } from './CloudProfileModal.js'
import { RunConfigSection } from './RunConfigSection.js'

interface ComputePanelProps {
  expanded: boolean
  refreshVersion?: number
  onToggleExpand: () => void
  onComputeChanged?: () => void
  onRunConfigSettingsSync?: (patch: {
    reactiveFollowup: ReactiveFollowupMode
    autoCritiqueRetry: boolean
  }) => void
}

export function ComputePanel({
  expanded,
  refreshVersion = 0,
  onToggleExpand,
  onComputeChanged,
  onRunConfigSettingsSync,
}: ComputePanelProps) {
  const [cloudState, setCloudState] = useState<CloudProfilesStateDto | null>(null)
  const [runConfig, setRunConfig] = useState<RunConfigDto | null>(null)
  const [loading, setLoading] = useState(true)
  const [busyKey, setBusyKey] = useState('')
  const [savingRunKey, setSavingRunKey] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [testMap, setTestMap] = useState<Record<string, CloudTestResultDto>>({})
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [modalState, setModalState] = useState<{
    open: boolean
    profile: CloudProfileDto | null
    preset?: CloudProviderId
    duplicate?: boolean
  }>({ open: false, profile: null })

  const reload = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [profilesRes, runCfgRes] = await Promise.all([
        api.getCloudProfiles(),
        api.getRunConfig(),
      ])
      setCloudState(profilesRes)
      setRunConfig(runCfgRes)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload, refreshVersion])

  const handleActivate = async (profileId: string | null, label: string): Promise<void> => {
    setBusyKey(profileId ?? '__local__')
    setError('')
    setNotice('')
    try {
      const next = await api.activateCloudProfile(profileId)
      setCloudState(next)
      setNotice(next.mode === 'local' ? '已热切换回本机 ComfyUI' : `已热切换至云端算力：${label}`)
      onComputeChanged?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyKey('')
    }
  }

  const handleTest = async (profileId: string): Promise<void> => {
    setBusyKey(`test:${profileId}`)
    setError('')
    try {
      const res = await api.testCloudProfile({ profileId })
      setTestMap(prev => ({ ...prev, [profileId]: res }))
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyKey('')
    }
  }

  const handleDelete = async (profileId: string): Promise<void> => {
    setBusyKey(`del:${profileId}`)
    setError('')
    setNotice('')
    try {
      const res = await api.deleteCloudProfile(profileId)
      setConfirmDeleteId(null)
      setCloudState({
        activeProfileId: res.activeProfileId,
        mode: res.mode,
        capabilities: res.capabilities,
        activeCloud: res.activeCloud,
        profiles: res.profiles,
      })
      setNotice(res.resetToLocal ? '已删除激活云端档案并自动切回本机 ComfyUI' : '已删除云端档案')
      if (res.resetToLocal) onComputeChanged?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusyKey('')
    }
  }

  const handleRunConfigUpdate = async (patch: RunConfigUpdateInput, key: string): Promise<void> => {
    setSavingRunKey(key)
    setError('')
    setNotice('')
    try {
      const updated = await api.updateRunConfig(patch)
      setRunConfig(updated)
      setNotice('运行设置已保存，下一次提交即生效')
      if (patch.reactiveFollowup !== undefined || patch.autoCritiqueRetry !== undefined) {
        onRunConfigSettingsSync?.({
          reactiveFollowup: updated.reactiveFollowup,
          autoCritiqueRetry: updated.autoCritiqueRetry,
        })
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSavingRunKey('')
    }
  }

  const isCloudMode = cloudState?.mode === 'cloud'
  const caps = cloudState?.capabilities

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex shrink-0 items-center justify-between border-b border-[var(--at-border)] px-3 py-2">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-[var(--at-ink)]">运行配置</div>
          <div className="text-[10px] text-[var(--at-ink-muted)]">运行设置与本机 / 云端算力热切换</div>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            title="刷新配置"
            disabled={loading}
            onClick={() => void reload()}
            className="rounded-lg p-1.5 text-[var(--at-ink-muted)] transition hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)] disabled:opacity-45"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            title={expanded ? '退出宽屏' : '宽屏展开'}
            onClick={onToggleExpand}
            className="rounded-lg p-1.5 text-[var(--at-ink-muted)] transition hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)]"
          >
            {expanded ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto p-3 text-xs">
        {notice && (
          <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] text-emerald-700 dark:text-emerald-300">
            {notice}
          </div>
        )}
        {error && (
          <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-700 dark:text-rose-300">
            {error}
          </div>
        )}

        {/* Section 1: 运行设置 */}
        <RunConfigSection
          config={runConfig}
          savingKey={savingRunKey}
          onUpdate={(patch, key) => void handleRunConfigUpdate(patch, key)}
        />

        {/* Section 2: 云端与算力配置 */}
        <section className="space-y-2.5 rounded-xl border border-[var(--at-border-strong)] bg-[var(--at-surface)] p-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="font-semibold text-[var(--at-ink)]">云端与算力配置</div>
              <div className="mt-0.5 text-[10px] text-[var(--at-ink-muted)]">
                免重启热切换，与 DSH / MCP 共享 cloud-profiles.json
              </div>
            </div>
            <button
              type="button"
              onClick={() => setModalState({ open: true, profile: null, preset: 'comfy-cloud' })}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[var(--at-accent)] px-2.5 py-1 text-[11px] font-medium text-[var(--at-accent-fg)] hover:bg-[var(--at-accent-hover)]"
            >
              <Plus className="h-3 w-3" />
              新建档案
            </button>
          </div>

          {/* Active summary + capability pills */}
          {cloudState && (
            <div className="rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] p-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5 font-medium text-[var(--at-ink)]">
                  {isCloudMode ? (
                    <Cloud className="h-3.5 w-3.5 shrink-0 text-[var(--at-accent)]" />
                  ) : (
                    <Cpu className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                  )}
                  <span className="truncate">
                    当前：{isCloudMode ? (cloudState.activeCloud?.name || '云端算力') : '本机 ComfyUI'}
                  </span>
                </div>
                {isCloudMode && cloudState.activeCloud?.provider && (
                  <span className="shrink-0 rounded-full bg-[var(--at-accent-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--at-accent)]">
                    {providerLabel(cloudState.activeCloud.provider)}
                  </span>
                )}
              </div>
              {caps && (
                <div className="mt-2 flex flex-wrap gap-1 text-[10px]">
                  <span className={`rounded px-1.5 py-0.5 ${caps.wsPreview ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'bg-[var(--at-surface)] text-[var(--at-ink-muted)]'}`}>
                    {caps.wsPreview ? '✓' : '·'} 潜空间预览
                  </span>
                  <span className={`rounded px-1.5 py-0.5 ${caps.objectInfo ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'bg-[var(--at-surface)] text-[var(--at-ink-muted)]'}`}>
                    {caps.objectInfo ? '✓' : '·'} 节点自省
                  </span>
                  <span className={`rounded px-1.5 py-0.5 ${caps.workflowBundle ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'bg-[var(--at-surface)] text-[var(--at-ink-muted)]'}`}>
                    {caps.workflowBundle ? '✓' : '·'} 整包导入
                  </span>
                  <span className={`rounded px-1.5 py-0.5 ${caps.localService ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'bg-[var(--at-surface)] text-[var(--at-ink-muted)]'}`}>
                    {caps.localService ? '✓' : '·'} 本机托管
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Local card */}
          <div
            className={`flex items-center justify-between gap-2 rounded-lg border p-2.5 ${
              !isCloudMode
                ? 'border-[var(--at-accent-border)] bg-[var(--at-accent-soft)]/50'
                : 'border-[var(--at-border)] bg-[var(--at-elevated)]'
            }`}
          >
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 font-medium text-[var(--at-ink)]">
                <Cpu className="h-3.5 w-3.5 shrink-0" />
                <span>本机 ComfyUI</span>
              </div>
              <div className="mt-0.5 text-[11px] text-[var(--at-ink-muted)]">直连本地 GPU 实例与托管服务</div>
            </div>
            {!isCloudMode ? (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--at-accent-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--at-accent)]">
                <Check className="h-3 w-3" />
                使用中
              </span>
            ) : (
              <button
                type="button"
                disabled={busyKey !== ''}
                onClick={() => void handleActivate(null, '本机 ComfyUI')}
                className="shrink-0 rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--at-ink)] hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)] disabled:opacity-45"
              >
                {busyKey === '__local__' ? '切换中…' : '切换'}
              </button>
            )}
          </div>

          {/* Cloud profile cards */}
          {cloudState && cloudState.profiles.length > 0 ? (
            <div className="space-y-2">
              {cloudState.profiles.map(item => {
                const active = isCloudMode && cloudState.activeProfileId === item.id
                const testRes = testMap[item.id]
                const confirming = confirmDeleteId === item.id
                return (
                  <div
                    key={item.id}
                    className={`space-y-2 rounded-lg border p-2.5 ${
                      active
                        ? 'border-[var(--at-accent-border)] bg-[var(--at-accent-soft)]/50'
                        : 'border-[var(--at-border)] bg-[var(--at-elevated)]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate font-medium text-[var(--at-ink)]">{item.name}</span>
                          <span className="rounded bg-[var(--at-surface)] px-1.5 py-0.5 text-[10px] text-[var(--at-ink-secondary)]">
                            {providerLabel(item.provider)}
                          </span>
                        </div>
                        <div className="mt-0.5 truncate font-mono text-[10px] text-[var(--at-ink-muted)]">
                          {item.endpoint}
                        </div>
                        <div className="mt-0.5 text-[10px] text-[var(--at-ink-secondary)]">
                          {authSummaryLabel(item)}
                        </div>
                      </div>
                      {active ? (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--at-accent-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--at-accent)]">
                          <Check className="h-3 w-3" />
                          使用中
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={busyKey !== ''}
                          onClick={() => void handleActivate(item.id, item.name)}
                          className="shrink-0 rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--at-ink)] hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)] disabled:opacity-45"
                        >
                          {busyKey === item.id ? '切换中…' : '切换'}
                        </button>
                      )}
                    </div>

                    {testRes && (
                      <div
                        className={`rounded px-2 py-1 text-[10px] ${
                          testRes.ok
                            ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                            : 'bg-rose-500/10 text-rose-700 dark:text-rose-300'
                        }`}
                      >
                        {testRes.ok ? '✓ ' : '✗ '}
                        {testRes.detail}（{testRes.latencyMs}ms
                        {typeof testRes.modelCount === 'number' ? ` · ${testRes.modelCount} 模型` : ''}）
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        disabled={busyKey !== ''}
                        onClick={() => void handleTest(item.id)}
                        className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2 py-0.5 text-[10px] text-[var(--at-ink-secondary)] hover:text-[var(--at-accent)] disabled:opacity-45"
                      >
                        <PlugZap className="h-3 w-3" />
                        {busyKey === `test:${item.id}` ? '测试中…' : '测试'}
                      </button>
                      <button
                        type="button"
                        disabled={busyKey !== ''}
                        onClick={() => setModalState({ open: true, profile: item })}
                        className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2 py-0.5 text-[10px] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)] disabled:opacity-45"
                      >
                        <Pencil className="h-3 w-3" />
                        编辑
                      </button>
                      <button
                        type="button"
                        disabled={busyKey !== ''}
                        onClick={() => setModalState({ open: true, profile: item, duplicate: true })}
                        className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2 py-0.5 text-[10px] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)] disabled:opacity-45"
                      >
                        <Copy className="h-3 w-3" />
                        复制
                      </button>
                      {confirming ? (
                        <>
                          <button
                            type="button"
                            disabled={busyKey !== ''}
                            onClick={() => void handleDelete(item.id)}
                            className="rounded-md bg-rose-600 px-2 py-0.5 text-[10px] font-medium text-white hover:bg-rose-700 disabled:opacity-45"
                          >
                            确认删除
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="rounded-md border border-[var(--at-border-strong)] px-2 py-0.5 text-[10px] text-[var(--at-ink-secondary)]"
                          >
                            取消
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          disabled={busyKey !== ''}
                          onClick={() => setConfirmDeleteId(item.id)}
                          className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2 py-0.5 text-[10px] text-rose-600 hover:bg-rose-500/10 dark:text-rose-400 disabled:opacity-45"
                        >
                          <Trash2 className="h-3 w-3" />
                          删除
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="rounded-lg border border-dashed border-[var(--at-border-strong)] p-3 text-center text-[11px] text-[var(--at-ink-muted)]">
              尚未添加云端档案，点击下方预设快速接入 Comfy Cloud、RunningHub 或自定义反代。
            </div>
          )}

          {/* Quick-create presets */}
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            <span className="text-[10px] text-[var(--at-ink-muted)]">快捷创建：</span>
            {(['comfy-cloud', 'runninghub', 'custom-comfy'] as const).map(p => (
              <button
                key={p}
                type="button"
                onClick={() => setModalState({ open: true, profile: null, preset: p })}
                className="rounded-md border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2 py-0.5 text-[10px] text-[var(--at-ink-secondary)] hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)]"
              >
                + {providerLabel(p)}
              </button>
            ))}
          </div>
        </section>
      </div>

      {modalState.open && (
        <CloudProfileModal
          profile={modalState.profile}
          presetProvider={modalState.preset}
          isDuplicate={modalState.duplicate}
          onClose={() => setModalState({ open: false, profile: null })}
          onSaved={(_saved, activated) => {
            setModalState({ open: false, profile: null })
            setNotice(activated ? '已保存并热切换至该云端档案' : '云端档案已保存')
            void reload()
            if (activated) onComputeChanged?.()
          }}
        />
      )}
    </div>
  )
}
