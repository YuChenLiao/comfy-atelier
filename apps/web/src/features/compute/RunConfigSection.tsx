import type { ReactiveFollowupMode, RunConfigDto, RunConfigUpdateInput } from '@atelier/shared'

interface RunConfigSectionProps {
  config: RunConfigDto | null
  savingKey: string
  onUpdate: (patch: RunConfigUpdateInput, key: string) => void
}

const FOLLOWUP_OPTIONS: Array<{ value: ReactiveFollowupMode; label: string }> = [
  { value: 'off', label: '关闭（静默后台）' },
  { value: 'done-only', label: '仅出图成功' },
  { value: 'all', label: '成功与失败' },
]

function ToggleSwitch({
  checked,
  disabled,
  label,
  onChange,
}: {
  checked: boolean
  disabled: boolean
  label: string
  onChange: (next: boolean) => void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full transition disabled:opacity-45 ${
        checked ? 'bg-[var(--at-accent)]' : 'bg-[var(--at-border-strong)]'
      }`}
    >
      <span
        className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
          checked ? 'translate-x-[18px]' : 'translate-x-[3px]'
        }`}
      />
    </button>
  )
}

export function RunConfigSection({ config, savingKey, onUpdate }: RunConfigSectionProps) {
  if (!config) {
    return (
      <div className="rounded-xl border border-[var(--at-border)] bg-[var(--at-surface)] p-3 text-xs text-[var(--at-ink-muted)]">
        正在读取运行设置…
      </div>
    )
  }

  const maxMinutes = Math.max(1, Math.round(config.runWaitMaxMs / 60_000))
  const busy = savingKey !== ''

  return (
    <section className="space-y-2.5 rounded-xl border border-[var(--at-border-strong)] bg-[var(--at-surface)] p-3 text-xs">
      <div className="flex items-center justify-between">
        <span className="font-semibold text-[var(--at-ink)]">运行设置</span>
        <span className="text-[10px] text-[var(--at-ink-muted)]">改完下一次提交即生效，无需重启</span>
      </div>

      {/* 1. 精确进度 (WebSocket) */}
      <div className="flex items-start gap-2.5 rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] p-2.5">
        <ToggleSwitch
          checked={config.progressStream}
          disabled={busy}
          label="精确进度（WebSocket）"
          onChange={next => onUpdate({ progressStream: next }, 'progressStream')}
        />
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-1.5 font-medium text-[var(--at-ink)]">
            <span>精确进度（WebSocket）</span>
            {config.progressStreamSource === 'config' && (
              <span className="rounded bg-[var(--at-surface)] px-1.5 py-0.5 text-[10px] font-normal text-[var(--at-ink-muted)]">
                配置默认
              </span>
            )}
          </div>
          <p className="text-[11px] leading-relaxed text-[var(--at-ink-secondary)]">
            开启后，面板与工具提交的运行都会通过 /ws 记录 n/N 百分比与实时潜空间预览帧（全程仅内存缓存、零落盘）。
          </p>
        </div>
      </div>

      {/* 2. 出图后同步等结果 */}
      <div className="flex items-start gap-2.5 rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] p-2.5">
        <ToggleSwitch
          checked={config.runWait === 'sync'}
          disabled={busy}
          label="出图后同步等结果"
          onChange={next => onUpdate({ runWait: next ? 'sync' : 'async' }, 'runWait')}
        />
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-1.5 font-medium text-[var(--at-ink)]">
            <span>出图后同步等结果</span>
            {config.runWaitSource === 'config' && (
              <span className="rounded bg-[var(--at-surface)] px-1.5 py-0.5 text-[10px] font-normal text-[var(--at-ink-muted)]">
                配置默认
              </span>
            )}
          </div>
          <p className="text-[11px] leading-relaxed text-[var(--at-ink-secondary)]">
            开启后，工具出图会等到产物落盘才返回（最多等 {maxMinutes} 分钟；超时转后台收图）；关闭时提交完即交回对话控制权，后台自动收图更新卡片。工具显式传 wait 仍以它为准。
          </p>
        </div>
      </div>

      {/* 3. 后台出图完成后提醒对话 */}
      <div className="space-y-1.5 rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] p-2.5">
        <div className="font-medium text-[var(--at-ink)]">后台出图完成后提醒对话</div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="后台出图完成后提醒对话">
          {FOLLOWUP_OPTIONS.map(opt => {
            const active = config.reactiveFollowup === opt.value
            return (
              <button
                key={opt.value}
                type="button"
                disabled={busy}
                onClick={() => {
                  if (!active) onUpdate({ reactiveFollowup: opt.value }, 'reactiveFollowup')
                }}
                className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition disabled:opacity-45 ${
                  active
                    ? 'border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] text-[var(--at-accent)]'
                    : 'border-[var(--at-border-strong)] bg-[var(--at-surface)] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]'
                }`}
              >
                {opt.label}
              </button>
            )
          })}
        </div>
        <p className="text-[11px] leading-relaxed text-[var(--at-ink-secondary)]">
          控制后台收图结束后是否主动唤醒对话汇报。「关闭」仅静默更新卡片与资产库；「仅出图成功」在成功时简评；「成功与失败」额外汇报真实执行失败。
        </p>
      </div>

      {/* 4. 出图异常自动审图微调 */}
      <div
        className={`flex items-start gap-2.5 rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] p-2.5 ${
          config.reactiveFollowup === 'off' ? 'opacity-55' : ''
        }`}
      >
        <ToggleSwitch
          checked={config.reactiveFollowup !== 'off' && config.autoCritiqueRetry}
          disabled={busy || config.reactiveFollowup === 'off'}
          label="出图异常时自动审图并微调重跑"
          onChange={next => onUpdate({ autoCritiqueRetry: next }, 'autoCritiqueRetry')}
        />
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="font-medium text-[var(--at-ink)]">出图异常时自动审图并微调重跑（最多 2 次）</div>
          <p className="text-[11px] leading-relaxed text-[var(--at-ink-secondary)]">
            {config.reactiveFollowup === 'off'
              ? '需先开启上方的「后台出图完成后提醒对话」才会生效。'
              : '仅在审图确认废图或严重崩坏时自动微调重跑，禁止批量重跑。'}
          </p>
        </div>
      </div>
    </section>
  )
}
