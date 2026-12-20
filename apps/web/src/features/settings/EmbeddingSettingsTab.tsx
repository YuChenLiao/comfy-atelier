import type {
  EmbeddingOnnxDtype,
  EmbeddingProviderKind,
  EmbeddingPublicSettings,
  UpdateEmbeddingSettingsRequest,
} from '@atelier/shared'

export interface EmbeddingDraft {
  provider: EmbeddingProviderKind
  model: string
  dtype: EmbeddingOnnxDtype
  hfMirror: string
  baseUrl: string
  apiKey: string
  clearApiKey: boolean
}

function normUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '')
}

function defaultModelForProvider(provider: EmbeddingProviderKind): string {
  if (provider === 'gemini') return 'gemini-embedding-001'
  if (provider === 'openai-compat') return 'text-embedding-3-small'
  if (provider === 'lexical-only') return ''
  return 'Xenova/bge-base-zh-v1.5'
}

export function createEmbeddingDraft(saved?: EmbeddingPublicSettings): EmbeddingDraft {
  const provider = saved?.provider ?? 'local-onnx'
  return {
    provider,
    model: saved?.model ?? defaultModelForProvider(provider),
    dtype: saved?.dtype ?? 'q8',
    hfMirror: saved?.hfMirror ?? '',
    baseUrl: saved?.baseUrl ?? '',
    apiKey: '',
    clearApiKey: false,
  }
}

export function isEmbeddingFreshKeyRequired(
  draft: EmbeddingDraft,
  saved?: EmbeddingPublicSettings,
): boolean {
  if (draft.provider !== 'openai-compat') return false
  const hasNewKey = draft.apiKey.trim() !== ''
  const urlTrimmed = normUrl(draft.baseUrl)
  const savedUrl = normUrl(saved?.baseUrl ?? '')
  // 1) Saving a new key requires baseUrl in the same request
  if (hasNewKey && urlTrimmed === '') return true
  // 2) Clearing baseUrl while a key is stored is disallowed unless explicitly clearing the key
  if (saved?.hasApiKey && urlTrimmed === '' && !draft.clearApiKey) return true
  // 3) Changing baseUrl when a key already exists requires a new key or explicit clear
  if (saved?.hasApiKey && urlTrimmed !== '' && urlTrimmed !== savedUrl && !hasNewKey && !draft.clearApiKey) {
    return true
  }
  return false
}

export function buildEmbeddingUpdatePayload(
  draft: EmbeddingDraft,
  saved?: EmbeddingPublicSettings,
): UpdateEmbeddingSettingsRequest {
  const payload: UpdateEmbeddingSettingsRequest = {
    provider: draft.provider,
    model: draft.model.trim(),
    dtype: draft.dtype,
    ...(draft.provider === 'local-onnx'
      ? { hfMirror: draft.hfMirror.trim() ? draft.hfMirror.trim() : null }
      : {}),
  }

  if (draft.provider === 'openai-compat') {
    const trimmedUrl = draft.baseUrl.trim()
    const trimmedKey = draft.apiKey.trim()
    const savedUrl = normUrl(saved?.baseUrl ?? '')
    if (draft.clearApiKey) {
      payload.apiKey = null
      if (trimmedUrl) payload.baseUrl = trimmedUrl
      else if (savedUrl) payload.baseUrl = null
    } else if (trimmedKey) {
      payload.baseUrl = trimmedUrl
      payload.apiKey = trimmedKey
    } else if (trimmedUrl && normUrl(trimmedUrl) !== savedUrl) {
      payload.baseUrl = trimmedUrl
    } else if (!trimmedUrl && savedUrl) {
      payload.baseUrl = null
    }
  }

  return payload
}

interface EmbeddingSettingsTabProps {
  draft: EmbeddingDraft
  saved?: EmbeddingPublicSettings
  dirty: boolean
  onChange: (next: EmbeddingDraft) => void
}

export function EmbeddingSettingsTab({ draft, saved, dirty, onChange }: EmbeddingSettingsTabProps) {
  const freshKeyNeeded = isEmbeddingFreshKeyRequired(draft, saved)

  const patch = (partial: Partial<EmbeddingDraft>): void => {
    onChange({ ...draft, ...partial })
  }

  return (
    <div className="space-y-3 text-xs">
      <label className="block space-y-1">
        <span className="text-[var(--at-ink-secondary)]">向量引擎（Embedding Provider）</span>
        <select
          aria-label="向量引擎"
          value={draft.provider}
          onChange={e => {
            const nextProvider = e.target.value as EmbeddingProviderKind
            const nextModel = nextProvider === saved?.provider && saved.model
              ? saved.model
              : defaultModelForProvider(nextProvider)
            patch({
              provider: nextProvider,
              model: nextModel,
              clearApiKey: false,
            })
          }}
          className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-2 text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
        >
          <option value="local-onnx">本地 ONNX 离线模型（默认 · 免费免 Key）</option>
          <option value="gemini">Gemini Embedding（复用 Gemini 配置）</option>
          <option value="openai-compat">OpenAI 兼容接口（硅基流动 / 中转）</option>
          <option value="lexical-only">仅词法检索（不下载模型、不调用向量 API）</option>
        </select>
      </label>

      {draft.provider === 'local-onnx' && (
        <>
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-[var(--at-ink-secondary)]">本地模型 ID（HuggingFace）</span>
              <button
                type="button"
                onClick={() => patch({ model: 'Xenova/bge-base-zh-v1.5', dtype: 'q8' })}
                className="rounded border border-[var(--at-border)] bg-[var(--at-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--at-ink-secondary)] hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)]"
              >
                推荐：bge-base-zh-v1.5
              </button>
            </div>
            <input
              aria-label="本地模型 ID"
              value={draft.model}
              onChange={e => patch({ model: e.target.value })}
              placeholder="Xenova/bge-base-zh-v1.5"
              className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-2 font-mono text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
            />
          </div>

          <label className="block space-y-1">
            <span className="text-[var(--at-ink-secondary)]">量化精度（dtype）</span>
            <select
              aria-label="量化精度"
              value={draft.dtype}
              onChange={e => patch({ dtype: e.target.value as EmbeddingOnnxDtype })}
              className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-2 text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
            >
              <option value="q8">q8 — INT8 量化（推荐，~100MB，精度几乎无损）</option>
              <option value="fp16">fp16 — 半精度（~200MB）</option>
              <option value="fp32">fp32 — 全精度（~400MB，速度较慢）</option>
              <option value="q4">q4 — 4-bit 极致压缩（~55MB）</option>
            </select>
          </label>

          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-[var(--at-ink-secondary)]">HuggingFace 下载镜像（可选）</span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => patch({ hfMirror: 'https://hf-mirror.com' })}
                  className="rounded border border-[var(--at-border)] bg-[var(--at-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--at-ink-secondary)] hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)]"
                >
                  hf-mirror.com
                </button>
                <button
                  type="button"
                  onClick={() => patch({ hfMirror: '' })}
                  className="rounded border border-[var(--at-border)] bg-[var(--at-elevated)] px-1.5 py-0.5 text-[10px] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]"
                >
                  官方默认
                </button>
              </div>
            </div>
            <input
              aria-label="HuggingFace 镜像地址"
              value={draft.hfMirror}
              onChange={e => patch({ hfMirror: e.target.value })}
              placeholder="留空走 huggingface.co，国内可填 https://hf-mirror.com"
              className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-2 font-mono text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
            />
          </div>
        </>
      )}

      {draft.provider === 'gemini' && (
        <div className="space-y-2">
          <label className="block space-y-1">
            <span className="text-[var(--at-ink-secondary)]">Gemini Embedding 模型 ID</span>
            <input
              aria-label="Gemini Embedding 模型"
              value={draft.model}
              onChange={e => patch({ model: e.target.value })}
              placeholder="gemini-embedding-001"
              className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-2 font-mono text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
            />
          </label>
          <p className="rounded-lg bg-[var(--at-elevated)] px-2.5 py-2 text-[11px] leading-relaxed text-[var(--at-ink-secondary)]">
            自动复用「模型与对话」中已保存的 Gemini API Key 与 Base URL，输出维度统一为 768 维。
          </p>
        </div>
      )}

      {draft.provider === 'openai-compat' && (
        <>
          <label className="block space-y-1">
            <span className="text-[var(--at-ink-secondary)]">Embedding Base URL</span>
            <input
              aria-label="Embedding Base URL"
              value={draft.baseUrl}
              onChange={e => patch({ baseUrl: e.target.value })}
              placeholder="https://api.siliconflow.cn/v1"
              className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-2 font-mono text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
            />
          </label>

          <label className="block space-y-1">
            <span className="flex items-center justify-between text-[var(--at-ink-secondary)]">
              <span>Embedding API Key</span>
              <span className="font-mono text-[10px] text-[var(--at-ink-muted)]">
                {draft.clearApiKey
                  ? '保存后将清除已存密钥'
                  : freshKeyNeeded
                    ? '地址已变更或未填 URL · 需配对填写'
                    : saved?.hasApiKey
                      ? `已保存 (${saved.apiKeyHint}) · 留空保留`
                      : '未配置'}
              </span>
            </span>
            <input
              aria-label="Embedding API Key"
              type="password"
              value={draft.apiKey}
              disabled={draft.clearApiKey}
              onChange={e => patch({ apiKey: e.target.value })}
              placeholder="sk-..."
              className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-2 font-mono text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)] disabled:opacity-50"
            />
          </label>

          {saved?.hasApiKey && (
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--at-ink-secondary)]">
              <input
                type="checkbox"
                checked={draft.clearApiKey}
                onChange={e => patch({ clearApiKey: e.target.checked, apiKey: '' })}
              />
              <span>清除已保存的 Embedding API Key</span>
            </label>
          )}

          <label className="block space-y-1">
            <span className="text-[var(--at-ink-secondary)]">Embedding 模型 ID</span>
            <input
              aria-label="Embedding 模型 ID"
              value={draft.model}
              onChange={e => patch({ model: e.target.value })}
              placeholder="BAAI/bge-m3 或 text-embedding-3-small"
              className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-2 font-mono text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
            />
          </label>
        </>
      )}

      {draft.provider === 'lexical-only' && (
        <div className="rounded-lg bg-[var(--at-elevated)] px-3 py-2.5 text-[11px] leading-relaxed text-[var(--at-ink-secondary)]">
          仅使用 PostgreSQL 中英文词法与 <code className="font-mono">pg_trgm</code> 检索，不下载本地模型也不调用远程 Embedding 接口。
        </div>
      )}

      <div className="rounded-lg border border-[var(--at-border)] bg-[var(--at-elevated)]/70 px-2.5 py-2 text-[11px] text-[var(--at-ink-muted)]">
        {dirty
          ? '配置已修改，点击下方「保存设置」后生效；保存后可在右侧工作台「知识库」标签中触发向量化同步。'
          : '索引覆盖率监控、同步与检索调试已集成在右侧工作台「知识库」标签中。'}
      </div>
    </div>
  )
}
