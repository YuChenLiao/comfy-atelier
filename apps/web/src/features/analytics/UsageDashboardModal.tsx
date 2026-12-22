import { useCallback, useEffect, useRef, useState } from 'react'
import { BarChart3, Coins, Cpu, Loader2, RefreshCw, Zap } from 'lucide-react'
import type { UsageDashboardResponse } from '@atelier/shared'
import { api } from '../../api/client.js'
import { Banner, Modal, ModalHeader } from '../../components/index.js'

const RANGE_OPTIONS = [
  { days: 7, label: '近 7 天' },
  { days: 14, label: '近 14 天' },
  { days: 30, label: '近 30 天' },
]

function formatCompactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return String(n)
}

function formatUsd(val: number): string {
  if (val === 0) return '$0.00'
  if (val < 0.01) return `$${val.toFixed(4)}`
  return `$${val.toFixed(2)}`
}

function formatPercent(ratio: number): string {
  return `${Math.round(ratio * 1000) / 10}%`
}

interface UsageDashboardModalProps {
  onClose: () => void
}

export function UsageDashboardModal({ onClose }: UsageDashboardModalProps) {
  const [days, setDays] = useState(14)
  const [data, setData] = useState<UsageDashboardResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const reqSeqRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)

  const load = useCallback(async (targetDays: number) => {
    abortRef.current?.abort()
    const ac = new AbortController()
    abortRef.current = ac
    const seq = ++reqSeqRef.current
    setLoading(true)
    setError('')
    setData(prev => (prev && prev.rangeDays !== targetDays ? null : prev))
    try {
      const res = await api.getUsageAnalytics(targetDays, ac.signal)
      if (ac.signal.aborted || seq !== reqSeqRef.current) return
      setData(res)
    } catch (err) {
      if (ac.signal.aborted || seq !== reqSeqRef.current) return
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      if (!ac.signal.aborted && seq === reqSeqRef.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load(days)
    return () => {
      abortRef.current?.abort()
    }
  }, [days, load])

  const maxDailyTokens = data?.daily.reduce((m, d) => Math.max(m, d.totalTokens), 0) ?? 0

  return (
    <Modal ariaLabel="用量与缓存成本仪表盘" onClose={onClose} size="2xl">
      <ModalHeader
        title="用量与缓存成本仪表盘"
        subtitle="统计本机画室各模型 Token 消耗、Prompt Cache 命中率与参考费用估算"
        onClose={onClose}
        className="px-5 py-3.5"
      />
      <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div role="group" aria-label="统计时间范围" className="inline-flex rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] p-0.5">
            {RANGE_OPTIONS.map(opt => (
              <button
                key={opt.days}
                type="button"
                aria-pressed={days === opt.days}
                onClick={() => setDays(opt.days)}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                  days === opt.days
                    ? 'bg-[var(--at-surface)] text-[var(--at-accent)] shadow-2xs'
                    : 'text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void load(days)}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-1 text-[11px] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)] disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </button>
        </div>

        {error && <Banner tone="error" message={error} />}

        {loading && !data ? (
          <div className="flex items-center justify-center gap-2 py-12 text-[var(--at-ink-muted)]">
            <Loader2 className="h-4 w-4 animate-spin" />
            正在汇总用量数据…
          </div>
        ) : data ? (
          <>
            {/* KPI Cards */}
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="rounded-xl border border-[var(--at-border)] bg-[var(--at-elevated)]/70 p-3">
                <div className="flex items-center gap-1 text-[11px] text-[var(--at-ink-muted)]">
                  <BarChart3 className="h-3.5 w-3.5 text-[var(--at-accent)]" />
                  总 Token 消耗
                </div>
                <div className="mt-1 font-mono text-lg font-semibold text-[var(--at-ink)]">
                  {formatCompactTokens(data.totals.totalTokens)}
                </div>
                <div className="mt-0.5 text-[10px] text-[var(--at-ink-muted)]">
                  输入 {formatCompactTokens(data.totals.promptTokens)} · 输出 {formatCompactTokens(data.totals.completionTokens)}
                </div>
              </div>

              <div className="rounded-xl border border-[var(--at-border)] bg-[var(--at-elevated)]/70 p-3">
                <div className="flex items-center gap-1 text-[11px] text-[var(--at-ink-muted)]">
                  <Zap className="h-3.5 w-3.5 text-emerald-500" />
                  Prompt Cache 命中率
                </div>
                <div className="mt-1 font-mono text-lg font-semibold text-emerald-600 dark:text-emerald-300">
                  {formatPercent(data.totals.cacheHitRate)}
                </div>
                <div className="mt-0.5 text-[10px] text-[var(--at-ink-muted)]">
                  命中 {formatCompactTokens(data.totals.cachedTokens)} tokens
                </div>
              </div>

              <div className="rounded-xl border border-[var(--at-border)] bg-[var(--at-elevated)]/70 p-3">
                <div className="flex items-center gap-1 text-[11px] text-[var(--at-ink-muted)]">
                  <Cpu className="h-3.5 w-3.5 text-sky-500" />
                  模型调用步数
                </div>
                <div className="mt-1 font-mono text-lg font-semibold text-[var(--at-ink)]">
                  {data.totals.turns}
                </div>
                <div className="mt-0.5 text-[10px] text-[var(--at-ink-muted)]">
                  涉及 {data.byModel.length} 个模型
                </div>
              </div>

              <div className="rounded-xl border border-[var(--at-border)] bg-[var(--at-elevated)]/70 p-3">
                <div className="flex items-center justify-between gap-1 text-[11px] text-[var(--at-ink-muted)]">
                  <span className="inline-flex items-center gap-1">
                    <Coins className="h-3.5 w-3.5 text-amber-500" />
                    估算费用
                  </span>
                  <span className="rounded bg-amber-500/15 px-1 py-0.5 text-[9px] font-medium text-amber-700 dark:text-amber-300">
                    仅供参考
                  </span>
                </div>
                <div className="mt-1 font-mono text-lg font-semibold text-[var(--at-ink)]">
                  {formatUsd(data.totals.estimatedCostUsd)}
                </div>
                <div className="mt-0.5 text-[10px] text-[var(--at-ink-muted)]">
                  USD 参考单价估算
                </div>
              </div>
            </div>

            {/* Daily Trend */}
            <div className="rounded-xl border border-[var(--at-border)] bg-[var(--at-elevated)]/50 p-3">
              <div className="mb-2 flex items-center justify-between">
                <span className="font-medium text-[var(--at-ink)]">每日用量趋势</span>
                <span className="text-[10px] text-[var(--at-ink-muted)]">绿色段为 Prompt Cache 占总 Token 比例</span>
              </div>
              {data.daily.length === 0 ? (
                <div className="py-5 text-center text-[11px] text-[var(--at-ink-muted)]">
                  近 {data.rangeDays} 天暂无模型调用记录
                </div>
              ) : (
                <div className="space-y-1.5">
                  {data.daily.map(day => {
                    const widthPct = day.totalTokens > 0 && maxDailyTokens > 0
                      ? Math.max(4, Math.round((day.totalTokens / maxDailyTokens) * 100))
                      : 0
                    const cachePct = day.totalTokens > 0
                      ? Math.min(100, Math.round((day.cachedTokens / day.totalTokens) * 100))
                      : 0
                    const barTitle = `${day.date}：输入 ${formatCompactTokens(day.promptTokens)}（缓存命中 ${formatCompactTokens(day.cachedTokens)}）· 输出 ${formatCompactTokens(day.completionTokens)} · 参考费用 ${formatUsd(day.estimatedCostUsd)}`
                    return (
                      <div key={day.date} title={barTitle} aria-label={barTitle} className="flex items-center gap-2 text-[11px]">
                        <span className="w-20 shrink-0 font-mono text-[10px] text-[var(--at-ink-muted)]">
                          {day.date}
                        </span>
                        <div className="h-3 flex-1 overflow-hidden rounded-full bg-[var(--at-surface)]">
                          {widthPct > 0 && (
                            <div
                              className="flex h-full overflow-hidden rounded-full bg-[var(--at-accent)]/75"
                              style={{ width: `${widthPct}%` }}
                            >
                              {cachePct > 0 && (
                                <div
                                  className="h-full bg-emerald-500/80"
                                  style={{ width: `${cachePct}%` }}
                                />
                              )}
                            </div>
                          )}
                        </div>
                        <span className="w-24 shrink-0 text-right font-mono text-[10px] text-[var(--at-ink-secondary)]">
                          {formatCompactTokens(day.totalTokens)} · {day.turns}步
                        </span>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            {/* By Model Table */}
            <div className="rounded-xl border border-[var(--at-border)] bg-[var(--at-elevated)]/50 p-3">
              <div className="mb-2 font-medium text-[var(--at-ink)]">按模型分布</div>
              {data.byModel.length === 0 ? (
                <div className="py-4 text-center text-[11px] text-[var(--at-ink-muted)]">暂无统计记录</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-[11px]">
                    <thead className="border-b border-[var(--at-border)] text-[10px] text-[var(--at-ink-muted)]">
                      <tr>
                        <th scope="col" className="py-1.5 pr-2 font-medium">模型</th>
                        <th scope="col" className="py-1.5 px-2 text-right font-medium">步数</th>
                        <th scope="col" className="py-1.5 px-2 text-right font-medium">输入</th>
                        <th scope="col" className="py-1.5 px-2 text-right font-medium">缓存命中</th>
                        <th scope="col" className="py-1.5 px-2 text-right font-medium">输出</th>
                        <th scope="col" className="py-1.5 pl-2 text-right font-medium">参考费用</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--at-border)]/60 font-mono">
                      {data.byModel.map(row => (
                        <tr key={`${row.provider}:${row.model}`}>
                          <td className="py-1.5 pr-2 font-sans text-[var(--at-ink)]">
                            <span className="font-medium">{row.model}</span>
                            <span className="ml-1.5 text-[10px] text-[var(--at-ink-muted)]">{row.provider}</span>
                          </td>
                          <td className="py-1.5 px-2 text-right text-[var(--at-ink-secondary)]">{row.turns}</td>
                          <td className="py-1.5 px-2 text-right text-[var(--at-ink-secondary)]">{formatCompactTokens(row.promptTokens)}</td>
                          <td className="py-1.5 px-2 text-right text-emerald-600 dark:text-emerald-300">
                            {formatPercent(row.cacheHitRate)}
                          </td>
                          <td className="py-1.5 px-2 text-right text-[var(--at-ink-secondary)]">{formatCompactTokens(row.completionTokens)}</td>
                          <td className="py-1.5 pl-2 text-right text-[var(--at-ink)]">{formatUsd(row.estimatedCostUsd)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="text-[10px] text-[var(--at-ink-muted)]">{data.pricingNote}</div>
          </>
        ) : null}
      </div>
    </Modal>
  )
}
