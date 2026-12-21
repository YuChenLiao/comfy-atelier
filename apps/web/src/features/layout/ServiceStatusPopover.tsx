import { useCallback, useEffect, useState } from 'react'
import { Activity, Check, Cloud, Cpu, Play, SlidersHorizontal, Square, Stethoscope, Trash2, Zap } from 'lucide-react'
import type { CloudProfilesStateDto, ServiceStatsDto } from '@atelier/shared'
import { api } from '../../api/client.js'

interface ServiceStatusPopoverProps {
  onRunDoctor: () => void
  onRefreshWorkbench?: () => void
  onOpenComputePanel?: () => void
  onComputeChanged?: () => void
}

function stateLabel(state: string | undefined, isCloud: boolean): string {
  if (state === 'ready' || state === 'external') return isCloud ? '云端在线' : '本机在线'
  if (state === 'starting') return '启动中…'
  if (state === 'failed') return '启动失败'
  return '未连接'
}

export function ServiceStatusPopover({
  onRunDoctor,
  onRefreshWorkbench,
  onOpenComputePanel,
  onComputeChanged,
}: ServiceStatusPopoverProps) {
  const [stats, setStats] = useState<ServiceStatsDto | null>(null)
  const [cloudState, setCloudState] = useState<CloudProfilesStateDto | null>(null)
  const [switchingId, setSwitchingId] = useState<string | null>(null)
  const [busy, setBusy] = useState<'' | 'start' | 'stop' | 'free' | 'interrupt'>('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  const pull = useCallback(async () => {
    try {
      const next = await api.getServiceStats()
      setStats(next)
    } catch {
      // keep previous snapshot on transient failure
    }
  }, [])

  const pullCloud = useCallback(async () => {
    if (typeof api.getCloudProfiles !== 'function') return
    try {
      const next = await api.getCloudProfiles()
      setCloudState(next)
    } catch {
      // tolerate environments/tests where cloud profiles endpoint is unavailable
    }
  }, [])

  useEffect(() => {
    void pullCloud()
  }, [pullCloud])

  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const schedule = (): void => {
      if (!alive) return
      timer = setTimeout(() => {
        if (!alive) return
        if (document.visibilityState === 'hidden') {
          schedule()
          return
        }
        void pull().finally(schedule)
      }, 5_000)
    }
    const onVis = (): void => {
      if (document.visibilityState === 'visible') void pull()
    }
    document.addEventListener('visibilitychange', onVis)
    void pull().finally(schedule)
    return () => {
      alive = false
      if (timer) clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [pull])

  const runAction = async (kind: 'start' | 'stop' | 'free' | 'interrupt'): Promise<void> => {
    setBusy(kind)
    setNotice('')
    setError('')
    try {
      if (kind === 'start') {
        const res = await api.startLocalService()
        if (!res.ok) setError(res.message || '启动失败')
        else setNotice('正在启动本机 ComfyUI…')
      } else if (kind === 'stop') {
        const res = await api.stopLocalService()
        setNotice(res.stopped ? '已停止本机 ComfyUI 进程' : (res.message || '未停止任何进程'))
      } else if (kind === 'free') {
        const res = await api.freeServiceMemory()
        if (!res.ok) setError(res.message || '释放显存失败')
        else setNotice('已请求释放显存')
      } else {
        const res = await api.interruptServiceRuns()
        if (!res.ok) setError(res.message || '中断失败')
        else setNotice(res.cancelledCount > 0 ? `已中断 ${res.cancelledCount} 个运行中任务` : '已发送中断信号')
      }
      await pull()
      onRefreshWorkbench?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy('')
    }
  }

  const switchCompute = async (profileId: string | null, label: string): Promise<void> => {
    setSwitchingId(profileId ?? '__local__')
    setNotice('')
    setError('')
    try {
      const next = await api.activateCloudProfile(profileId)
      setCloudState(next)
      setNotice(next.mode === 'local' ? '已切换至本机 ComfyUI' : `已切换至 ${label}`)
      await pull()
      onComputeChanged?.()
      onRefreshWorkbench?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSwitchingId(null)
    }
  }

  const isCloud = stats?.mode === 'cloud'
  const localService = stats?.capabilities.localService ?? !isCloud
  const svcState = stats?.service.state
  const online = svcState === 'ready' || svcState === 'external'
  const canStart = localService && (svcState === 'unknown' || svcState === 'failed')
  const canStop = localService && Boolean(stats?.service.managed)

  return (
    <div
      role="dialog"
      aria-label="算力服务状态"
      className="absolute left-0 top-full z-40 mt-2 w-80 rounded-2xl border border-[var(--at-border-strong)] bg-[var(--at-surface)] p-3.5 text-xs text-[var(--at-ink)] shadow-2xl"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 font-semibold">
            <span
              className={`h-2 w-2 rounded-full ${
                online ? 'bg-emerald-500' : svcState === 'starting' ? 'bg-amber-500 animate-pulse' : 'bg-[var(--at-ink-muted)]'
              }`}
            />
            <span className="truncate">
              {stats
                ? (isCloud ? (stats.activeCloudName || '云端算力') : '本机 ComfyUI')
                : '读取状态中…'}
            </span>
          </div>
          {stats?.service.baseUrl && (
            <div className="mt-0.5 truncate font-mono text-[10px] text-[var(--at-ink-muted)]">
              {stats.service.baseUrl}
            </div>
          )}
        </div>
        <span className="shrink-0 rounded-full bg-[var(--at-elevated)] px-2 py-0.5 text-[10px] text-[var(--at-ink-secondary)]">
          {stateLabel(svcState, Boolean(isCloud))}
        </span>
      </div>

      {stats?.service.detail && !online && (
        <div className="mt-2 rounded-lg bg-[var(--at-elevated)] px-2.5 py-1.5 text-[11px] text-[var(--at-ink-secondary)]">
          {stats.service.detail}
        </div>
      )}

      {/* 快速切换算力 */}
      {cloudState && (
        <div className="mt-3 border-t border-[var(--at-border)] pt-2.5">
          <div className="mb-1.5 flex items-center justify-between text-[11px] text-[var(--at-ink-secondary)]">
            <span className="font-medium">快速切换算力</span>
            <span className="text-[10px] text-[var(--at-ink-muted)]">免重启</span>
          </div>
          <div className="max-h-32 space-y-1 overflow-y-auto">
            <button
              type="button"
              disabled={switchingId !== null || (!isCloud && cloudState.mode === 'local')}
              onClick={() => void switchCompute(null, '本机 ComfyUI')}
              className={`flex w-full items-center justify-between gap-2 rounded-lg border px-2 py-1 text-left text-[11px] transition disabled:cursor-default ${
                cloudState.mode === 'local'
                  ? 'border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] text-[var(--at-accent)]'
                  : 'border-[var(--at-border)] bg-[var(--at-elevated)] text-[var(--at-ink)] hover:border-[var(--at-accent-border)]'
              }`}
            >
              <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                <Cpu className="h-3 w-3 shrink-0" />
                <span className="truncate">本机 ComfyUI</span>
              </span>
              {cloudState.mode === 'local' ? (
                <Check className="h-3 w-3 shrink-0" />
              ) : switchingId === '__local__' ? (
                <span className="shrink-0 text-[10px]">切换中…</span>
              ) : null}
            </button>
            {cloudState.profiles.map(item => {
              const active = cloudState.mode === 'cloud' && cloudState.activeProfileId === item.id
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={switchingId !== null || active}
                  onClick={() => void switchCompute(item.id, item.name)}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg border px-2 py-1 text-left text-[11px] transition disabled:cursor-default ${
                    active
                      ? 'border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] text-[var(--at-accent)]'
                      : 'border-[var(--at-border)] bg-[var(--at-elevated)] text-[var(--at-ink)] hover:border-[var(--at-accent-border)]'
                  }`}
                >
                  <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                    <Cloud className="h-3 w-3 shrink-0" />
                    <span className="truncate">{item.name}</span>
                  </span>
                  {active ? (
                    <Check className="h-3 w-3 shrink-0" />
                  ) : switchingId === item.id ? (
                    <span className="shrink-0 text-[10px]">切换中…</span>
                  ) : null}
                </button>
              )
            })}
          </div>
        </div>
      )}

      {/* GPU 显存状态 */}
      {!isCloud && stats && (
        <div className="mt-3 space-y-1.5">
          {stats.gpu.length === 0 ? (
            <div className="flex items-center gap-1.5 text-[11px] text-[var(--at-ink-muted)]">
              <Cpu className="h-3.5 w-3.5" />
              显存信息暂不可用
            </div>
          ) : (
            stats.gpu.map((g, i) => (
              <div key={`${g.name}-${i}`} className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="truncate font-medium text-[var(--at-ink-secondary)]">{g.name}</span>
                  <span className="font-mono text-[10px] text-[var(--at-ink-muted)]">显存 {g.vramUsedPct}%</span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--at-elevated)]">
                  <div
                    style={{ width: `${Math.min(100, Math.max(0, g.vramUsedPct))}%` }}
                    className={`h-full rounded-full transition-all ${
                      g.vramUsedPct >= 90 ? 'bg-rose-500' : g.vramUsedPct >= 70 ? 'bg-amber-500' : 'bg-emerald-500'
                    }`}
                  />
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* 活跃任务队列 */}
      <div className="mt-3 border-t border-[var(--at-border)] pt-2.5">
        <div className="mb-1.5 flex items-center justify-between text-[11px] text-[var(--at-ink-secondary)]">
          <span className="inline-flex items-center gap-1 font-medium">
            <Activity className="h-3.5 w-3.5" />
            活跃任务
          </span>
          <span className="font-mono">{stats?.active.length ?? 0}</span>
        </div>
        {stats && stats.active.length > 0 ? (
          <ul className="max-h-28 space-y-1 overflow-y-auto">
            {stats.active.map(item => (
              <li
                key={item.promptId}
                className="flex items-center justify-between gap-2 rounded-lg bg-[var(--at-elevated)] px-2 py-1 text-[11px]"
              >
                <span className="truncate font-mono text-[var(--at-ink)]">
                  {item.workflowId || item.promptId.slice(0, 8)}
                </span>
                <span className="shrink-0 text-[10px] text-[var(--at-ink-muted)]">
                  {item.state === 'running' && item.progress && item.progress.max > 0
                    ? `${Math.round((item.progress.value / item.progress.max) * 100)}%`
                    : item.state === 'queued' && item.queuePosition !== undefined
                      ? `排队 #${item.queuePosition}`
                      : item.state === 'running' ? '运行中' : '排队中'}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <div className="text-[11px] text-[var(--at-ink-muted)]">当前没有排队或运行中的任务</div>
        )}
      </div>

      {/* 快捷操作（无运行设置、无云端配置） */}
      <div className="mt-3 flex flex-wrap gap-1.5 border-t border-[var(--at-border)] pt-2.5">
        {canStart && (
          <button
            type="button"
            disabled={busy !== ''}
            onClick={() => void runAction('start')}
            className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-700 hover:bg-emerald-500/20 disabled:opacity-45 dark:text-emerald-300"
          >
            <Play className="h-3 w-3" />
            启动服务
          </button>
        )}
        <button
          type="button"
          disabled={busy !== ''}
          onClick={() => void runAction('interrupt')}
          className="inline-flex items-center gap-1 rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-1 text-[11px] text-[var(--at-ink)] hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)] disabled:opacity-45"
        >
          <Zap className="h-3 w-3" />
          中断任务
        </button>
        {localService && (
          <button
            type="button"
            disabled={busy !== ''}
            onClick={() => void runAction('free')}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-1 text-[11px] text-[var(--at-ink)] hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)] disabled:opacity-45"
          >
            <Trash2 className="h-3 w-3" />
            释放显存
          </button>
        )}
        <button
          type="button"
          onClick={onRunDoctor}
          className="inline-flex items-center gap-1 rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-1 text-[11px] text-[var(--at-ink)] hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)]"
        >
          <Stethoscope className="h-3 w-3" />
          环境自检
        </button>
        {onOpenComputePanel && (
          <button
            type="button"
            onClick={onOpenComputePanel}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-1 text-[11px] text-[var(--at-ink)] hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)]"
          >
            <SlidersHorizontal className="h-3 w-3" />
            打开运行配置
          </button>
        )}
        {canStop && (
          <button
            type="button"
            disabled={busy !== ''}
            onClick={() => void runAction('stop')}
            className="inline-flex items-center gap-1 rounded-lg border border-rose-500/35 bg-rose-500/10 px-2.5 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-500/20 disabled:opacity-45 dark:text-rose-300"
          >
            <Square className="h-3 w-3" />
            停止服务
          </button>
        )}
      </div>

      {notice && (
        <div className="mt-2 rounded-lg bg-[var(--at-accent-soft)] px-2.5 py-1 text-[11px] text-[var(--at-accent)]">
          {notice}
        </div>
      )}
      {error && (
        <div className="mt-2 rounded-lg bg-rose-500/10 px-2.5 py-1 text-[11px] text-rose-600 dark:text-rose-300">
          {error}
        </div>
      )}
    </div>
  )
}
