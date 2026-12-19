import { Cloud, Cpu, Database, Layers } from 'lucide-react'
import type { LlmProviderId, ModelInfo, PublicSettings, ToolsetMode, WorkbenchStatusDto } from '@atelier/shared'

interface TopStatusBarProps {
  workbench: WorkbenchStatusDto | null
  settings: PublicSettings | null
  provider: LlmProviderId
  model: string
  toolset: ToolsetMode
  models: ModelInfo[]
  disabled?: boolean
  onProviderChange: (p: LlmProviderId) => void
  onModelChange: (m: string) => void
  onToolsetChange: (t: ToolsetMode) => void
}

export function TopStatusBar({
  workbench,
  settings,
  provider,
  model,
  toolset,
  models,
  disabled,
  onProviderChange,
  onModelChange,
  onToolsetChange,
}: TopStatusBarProps) {
  const providerModels = models.filter(m => m.provider === provider)
  const hasKey = settings?.providers[provider]?.hasApiKey ?? false
  const isCloud = workbench?.mode === 'cloud'
  const ready = workbench?.serviceState === 'ready' || workbench?.serviceState === 'external'

  return (
    <header className="flex h-13 shrink-0 items-center justify-between border-b border-white/[0.07] bg-[#0d0f14]/90 px-4 backdrop-blur">
      <div className="flex items-center gap-2 text-xs">
        <div
          className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 ${
            ready
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
              : 'border-white/[0.1] bg-white/[0.04] text-zinc-400'
          }`}
        >
          {isCloud ? <Cloud className="h-3.5 w-3.5" /> : <Cpu className="h-3.5 w-3.5" />}
          <span className="font-medium">
            {workbench ? (isCloud ? '云端算力' : '本机 ComfyUI') : '检测算力中…'}
          </span>
          {workbench && (
            <span className="text-[11px] opacity-75">
              · {workbench.enabledWorkflowCount} 模板
              {workbench.activeRuns > 0 ? ` · ${workbench.activeRuns} 运行中` : ''}
            </span>
          )}
        </div>

        {settings && (
          <div className="hidden items-center gap-1 rounded-full border border-white/[0.07] bg-white/[0.03] px-2 py-1 text-[11px] text-zinc-500 sm:flex">
            <Database className="h-3 w-3" />
            <span>{settings.database.driver}</span>
            {settings.database.pgvector && <span className="text-amber-300/80">pgvector</span>}
          </div>
        )}
      </div>

      <div className="flex items-center gap-2">
        <select
          value={provider}
          disabled={disabled}
          onChange={e => onProviderChange(e.target.value as LlmProviderId)}
          className="rounded-md border border-white/[0.1] bg-[#151820] px-2 py-1 text-xs text-zinc-200 outline-none focus:border-amber-400/50 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <option value="deepseek">OpenAI 兼容</option>
          <option value="gemini">Gemini 原生</option>
        </select>

        <select
          value={model}
          disabled={disabled}
          onChange={e => onModelChange(e.target.value)}
          className={`max-w-[180px] rounded-md border bg-[#151820] px-2 py-1 text-xs text-zinc-200 outline-none focus:border-amber-400/50 disabled:cursor-not-allowed disabled:opacity-50 ${
            hasKey ? 'border-white/[0.1]' : 'border-amber-500/40'
          }`}
        >
          {providerModels.length === 0 ? (
            <option value={model}>{model}</option>
          ) : (
            <>
              {!providerModels.some(m => m.id === model) && <option value={model}>{model}</option>}
              {providerModels.map(m => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </>
          )}
        </select>

        <div className="flex items-center gap-1 rounded-md border border-white/[0.1] bg-[#151820] px-1.5 py-0.5 text-[11px]">
          <Layers className="h-3 w-3 text-zinc-500" />
          <select
            value={toolset}
            disabled={disabled}
            onChange={e => onToolsetChange(e.target.value as ToolsetMode)}
            title="工具集档位（lite 更省上下文，full 含全部素材专库）"
            className="bg-transparent py-0.5 text-xs text-zinc-300 outline-none disabled:cursor-not-allowed disabled:opacity-50"
          >
            <option value="lite">lite (5)</option>
            <option value="core">core (8)</option>
            <option value="full">full (15)</option>
          </select>
        </div>
      </div>
    </header>
  )
}
