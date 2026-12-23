import { Database, Loader2, RefreshCw } from 'lucide-react'
import type { AutoCompactMode, LlmProviderId, LlmSamplingPreset, LlmThinkingLevel, ModelInfo, PublicSettings, ReactiveFollowupMode } from '@atelier/shared'
import { isLoopbackUrlClient, isOfficialDeepSeekUrlClient, normalizeUrlClient } from './openai-profiles-draft.js'
import type { OpenAiProfileDraft } from './openai-profiles-draft.js'
import { OpenAiProfilesBar } from './OpenAiProfilesBar.js'

export interface LlmPresetItem {
  label: string
  provider: LlmProviderId
  baseUrl: string
  allowNoKey?: boolean
}

const PRESETS: LlmPresetItem[] = [
  { label: 'DeepSeek', provider: 'deepseek', baseUrl: 'https://api.deepseek.com' },
  { label: 'Ollama (本地)', provider: 'deepseek', baseUrl: 'http://127.0.0.1:11434/v1', allowNoKey: true },
  { label: 'LM Studio', provider: 'deepseek', baseUrl: 'http://127.0.0.1:1234/v1', allowNoKey: true },
  { label: 'OpenRouter', provider: 'deepseek', baseUrl: 'https://openrouter.ai/api/v1' },
  { label: '硅基流动', provider: 'deepseek', baseUrl: 'https://api.siliconflow.cn/v1' },
  { label: 'Gemini', provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com' },
]

interface LlmSettingsTabProps {
  settings: PublicSettings
  provider: LlmProviderId
  openaiDrafts: OpenAiProfileDraft[]
  activeOpenaiId: string
  activeUrl: string
  activeKeyDraft: string
  activeHasSavedKey: boolean
  activeKeyHint: string
  defaultModel: string
  reactiveFollowup: ReactiveFollowupMode
  autoCritiqueRetry: boolean
  samplingPreset: LlmSamplingPreset
  defaultThinkingLevel: LlmThinkingLevel
  autoCompactMode: AutoCompactMode
  autoCompactThresholdTokens: number
  fetchedModels: ModelInfo[]
  fetching: boolean
  fetchHint: { ok: boolean; text: string } | null
  needsFreshKey: boolean
  hasUsableKey: boolean
  onChangeProvider: (p: LlmProviderId) => void
  onSelectOpenAiProfile: (id: string) => void
  onAddOpenAiProfile: () => void
  onRenameOpenAiProfile: (id: string, name: string) => void
  onDeleteOpenAiProfile: (id: string) => void
  onToggleClearOpenAiKey: (id: string, clear: boolean) => void
  onChangeUrl: (p: LlmProviderId, url: string) => void
  onChangeKey: (p: LlmProviderId, key: string) => void
  onChangeModel: (model: string) => void
  onChangeReactiveFollowup: (mode: ReactiveFollowupMode) => void
  onChangeAutoCritiqueRetry: (enabled: boolean) => void
  onChangeSamplingPreset: (preset: LlmSamplingPreset) => void
  onChangeDefaultThinkingLevel: (level: LlmThinkingLevel) => void
  onChangeAutoCompactMode: (mode: AutoCompactMode) => void
  onChangeAutoCompactThreshold: (tokens: number) => void
  onApplyPreset: (preset: LlmPresetItem) => void
  onDiscover: () => void
}

export function LlmSettingsTab({
  settings,
  provider,
  openaiDrafts,
  activeOpenaiId,
  activeUrl,
  activeKeyDraft,
  activeHasSavedKey,
  activeKeyHint,
  defaultModel,
  reactiveFollowup,
  autoCritiqueRetry,
  samplingPreset,
  defaultThinkingLevel,
  autoCompactMode,
  autoCompactThresholdTokens,
  fetchedModels,
  fetching,
  fetchHint,
  needsFreshKey,
  hasUsableKey,
  onChangeProvider,
  onSelectOpenAiProfile,
  onAddOpenAiProfile,
  onRenameOpenAiProfile,
  onDeleteOpenAiProfile,
  onToggleClearOpenAiKey,
  onChangeUrl,
  onChangeKey,
  onChangeModel,
  onChangeReactiveFollowup,
  onChangeAutoCritiqueRetry,
  onChangeSamplingPreset,
  onChangeDefaultThinkingLevel,
  onChangeAutoCompactMode,
  onChangeAutoCompactThreshold,
  onApplyPreset,
  onDiscover,
}: LlmSettingsTabProps) {
  const isLoopback = provider === 'deepseek' && isLoopbackUrlClient(activeUrl)

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] px-3 py-2 text-xs text-[var(--at-ink-secondary)]">
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <Database className="h-3.5 w-3.5 shrink-0 text-[var(--at-accent)]" />
          {settings.database.driver === 'pglite' ? 'PGlite (PostgreSQL WASM)' : '外部 PostgreSQL'}
        </span>
        <span className={`whitespace-nowrap ${settings.database.pgvector ? 'text-emerald-600 dark:text-emerald-400' : 'text-[var(--at-ink-muted)]'}`}>
          · pgvector {settings.database.pgvector ? '已启用' : '未启用'}
        </span>
        <span className={`whitespace-nowrap ${settings.database.pgTrgm ? 'text-emerald-600 dark:text-emerald-400' : 'text-[var(--at-ink-muted)]'}`}>
          · pg_trgm {settings.database.pgTrgm ? '已启用' : '未启用'}
        </span>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-[11px] text-[var(--at-ink-muted)]">快捷填入：</span>
        {PRESETS.map(p => {
          const active = provider === p.provider && normalizeUrlClient(activeUrl) === normalizeUrlClient(p.baseUrl)
          return (
            <button
              key={p.label}
              type="button"
              aria-pressed={active}
              onClick={() => onApplyPreset(p)}
              className={`rounded-md border px-2 py-0.5 text-[11px] transition ${
                active
                  ? 'border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] text-[var(--at-accent)]'
                  : 'border-[var(--at-border)] bg-[var(--at-elevated)] text-[var(--at-ink-secondary)] hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)]'
              }`}
            >
              {p.label}
            </button>
          )
        })}
      </div>

      <div className="space-y-3 text-xs">
        <label className="block space-y-1">
          <span className="text-[var(--at-ink-secondary)]">接口协议</span>
          <select
            value={provider}
            onChange={e => onChangeProvider(e.target.value as LlmProviderId)}
            className="at-input py-2"
          >
            <option value="deepseek">OpenAI 兼容（多配置 / DeepSeek / Ollama / 中转）</option>
            <option value="gemini">Gemini 原生接口</option>
          </select>
        </label>

        {provider === 'deepseek' && (
          <OpenAiProfilesBar
            drafts={openaiDrafts}
            activeId={activeOpenaiId}
            onSelect={onSelectOpenAiProfile}
            onAdd={onAddOpenAiProfile}
            onRename={onRenameOpenAiProfile}
            onDelete={onDeleteOpenAiProfile}
            onToggleClearKey={onToggleClearOpenAiKey}
          />
        )}

        <label className="block space-y-1">
          <span className="text-[var(--at-ink-secondary)]">Base URL</span>
          <input
            value={activeUrl}
            onChange={e => {
              const val = e.target.value
              if (/generativelanguage\.googleapis\.com/i.test(val) && provider !== 'gemini') {
                onChangeProvider('gemini')
                onChangeUrl('gemini', val)
              } else {
                onChangeUrl(provider, val)
              }
            }}
            placeholder={provider === 'gemini' ? 'https://generativelanguage.googleapis.com' : 'https://api.deepseek.com'}
            className="at-input py-2 font-mono"
          />
        </label>

        <label className="block space-y-1">
          <span className="flex items-center justify-between text-[var(--at-ink-secondary)]">
            <span>API Key</span>
            <span className="font-mono text-[10px] text-[var(--at-ink-muted)]">
              {needsFreshKey
                ? '地址已变更 · 需重新填写 Key（或清空旧 Key）'
                : activeHasSavedKey
                  ? `已保存 (${activeKeyHint}) · 留空保留`
                  : isLoopback
                    ? '本机回环 · 可留空'
                    : '未配置'}
            </span>
          </span>
          <input
            type="password"
            value={activeKeyDraft}
            onChange={e => onChangeKey(provider, e.target.value)}
            placeholder={provider === 'gemini' ? 'AIza...' : isLoopback ? '可留空（本机 Ollama / LM Studio）' : 'sk-...'}
            className="at-input py-2 font-mono"
          />
        </label>

        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <span className="text-[var(--at-ink-secondary)]">默认模型</span>
            <div className="flex items-center gap-2">
              {fetchHint && (
                <span className={`text-[11px] ${fetchHint.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-300'}`}>
                  {fetchHint.text}
                </span>
              )}
              <button
                type="button"
                disabled={fetching || !hasUsableKey}
                onClick={onDiscover}
                className="inline-flex items-center gap-1 rounded-md border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2 py-0.5 text-[11px] text-[var(--at-ink-secondary)] transition hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)] disabled:opacity-40"
              >
                {fetching ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
                拉取模型
              </button>
            </div>
          </div>

          {fetchedModels.length > 0 ? (
            <select
              aria-label="默认模型"
              value={defaultModel}
              onChange={e => onChangeModel(e.target.value)}
              className="at-input py-2 font-mono"
            >
              {defaultModel && !fetchedModels.some(m => m.id === defaultModel) && (
                <option value={defaultModel}>{defaultModel}</option>
              )}
              {fetchedModels.map(m => (
                <option key={m.id} value={m.id}>
                  {m.label !== m.id ? `${m.label} (${m.id})` : m.id}
                </option>
              ))}
            </select>
          ) : (
            <input
              aria-label="默认模型"
              value={defaultModel}
              onChange={e => onChangeModel(e.target.value)}
              placeholder={provider === 'gemini' || !isOfficialDeepSeekUrlClient(activeUrl) ? '点击「拉取模型」选择或手动输入模型名' : 'deepseek-chat'}
              className="at-input py-2 font-mono"
            />
          )}
        </div>

        <label className="block space-y-1">
          <span className="text-[var(--at-ink-secondary)]">采样策略（发散度编排）</span>
          <select
            aria-label="采样策略（发散度编排）"
            value={samplingPreset}
            onChange={e => onChangeSamplingPreset(e.target.value as LlmSamplingPreset)}
            className="at-input py-2"
          >
            <option value="auto">分阶段自动编排（推荐：工具精准 / 写词发散 / 总结均衡）</option>
            <option value="precise">精准优先（低发散，稳定遵从参数与指令）</option>
            <option value="balanced">均衡模式（通用创作与沟通）</option>
            <option value="creative">创意发散（丰富画风与提示词联想）</option>
            <option value="provider_default">跟随模型默认（不传 temperature / top_p）</option>
          </select>
          <span className="block text-[10px] text-[var(--at-ink-muted)]">
            DeepSeek 4 开启思考模式或推理专用模型会自动跳过采样参数；不改动提示词前缀，保持 KV Cache 命中率。
          </span>
        </label>

        <label className="block space-y-1">
          <span className="text-[var(--at-ink-secondary)]">默认思考等级</span>
          <select
            aria-label="默认思考等级"
            value={provider !== 'gemini' && defaultThinkingLevel === 'medium' ? 'high' : defaultThinkingLevel}
            onChange={e => onChangeDefaultThinkingLevel(e.target.value as LlmThinkingLevel)}
            className="at-input py-2"
          >
            <option value="auto">默认（跟随模型自身策略）</option>
            <option value="off">关闭思考（快速直出）</option>
            <option value="low">低思考（轻量推理）</option>
            {provider === 'gemini' && <option value="medium">中思考（均衡推理）</option>}
            <option value="high">高思考（深度规划）</option>
            <option value="max">极高思考（最大推理深度）</option>
          </select>
          <span className="block text-[10px] text-[var(--at-ink-muted)]">
            按 Gemini 4（thinkingLevel）与 DeepSeek 4（thinking + reasoning_effort）原生协议下发；对话输入框可随时按会话覆写。
          </span>
        </label>

        <label className="block space-y-1">
          <span className="text-[var(--at-ink-secondary)]">后台出图完成后自动汇报</span>
          <select
            aria-label="后台出图完成后自动汇报"
            value={reactiveFollowup}
            onChange={e => onChangeReactiveFollowup(e.target.value as ReactiveFollowupMode)}
            className="at-input py-2"
          >
            <option value="done-only">仅成功时自动简评（推荐）</option>
            <option value="all">成功与失败均自动汇报</option>
            <option value="off">关闭（仅静默更新卡片）</option>
          </select>
        </label>

        <label
          className={`flex items-start gap-2 rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)] px-2.5 py-2 ${
            reactiveFollowup === 'off' ? 'opacity-55' : 'cursor-pointer'
          }`}
        >
          <input
            type="checkbox"
            aria-label="出图异常时自动审图并微调重跑"
            checked={reactiveFollowup !== 'off' && autoCritiqueRetry}
            disabled={reactiveFollowup === 'off'}
            onChange={e => onChangeAutoCritiqueRetry(e.target.checked)}
            className="mt-0.5 h-3.5 w-3.5 rounded accent-[var(--at-accent)]"
          />
          <span className="space-y-0.5">
            <span className="block font-medium text-[var(--at-ink)]">出图异常时自动审图并微调重跑（最多 2 次）</span>
            <span className="block text-[10px] text-[var(--at-ink-muted)]">
              {reactiveFollowup === 'off'
                ? '需先开启上方的「后台出图完成后自动汇报」才会生效'
                : '仅在审图确认废图或严重崩坏时触发，禁止批量重跑'}
            </span>
          </span>
        </label>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <label className="block space-y-1">
            <span className="text-[var(--at-ink-secondary)]">长对话上下文压缩策略</span>
            <select
              aria-label="长对话上下文压缩策略"
              value={autoCompactMode}
              onChange={e => onChangeAutoCompactMode(e.target.value as AutoCompactMode)}
              className="at-input py-2"
            >
              <option value="suggest">达到阈值时提示建议（默认）</option>
              <option value="auto">达到阈值后自动压缩</option>
            </select>
          </label>
          <label className="block space-y-1">
            <span className="text-[var(--at-ink-secondary)]">压缩触发阈值</span>
            <select
              aria-label="压缩触发阈值"
              value={String(autoCompactThresholdTokens)}
              onChange={e => onChangeAutoCompactThreshold(Number(e.target.value))}
              className="at-input py-2"
            >
              <option value="32000">32k tokens</option>
              <option value="64000">64k tokens（推荐）</option>
              <option value="96000">96k tokens</option>
              <option value="128000">128k tokens</option>
              {![32000, 64000, 96000, 128000].includes(autoCompactThresholdTokens) && (
                <option value={String(autoCompactThresholdTokens)}>
                  {Math.round(autoCompactThresholdTokens / 1000)}k tokens（当前）
                </option>
              )}
            </select>
          </label>
        </div>
      </div>
    </>
  )
}
