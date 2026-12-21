import { useEffect, useState } from 'react'
import { Check, ChevronDown, ChevronRight, Loader2, PlugZap, X } from 'lucide-react'
import type {
  CloudAuthMode,
  CloudProfileDto,
  CloudProfileUpsertInput,
  CloudProviderId,
  CloudTestResultDto,
} from '@atelier/shared'
import { api } from '../../api/client.js'
import { CLOUD_PRESETS, providerLabel } from './cloud-presets.js'

interface CloudProfileModalProps {
  profile: CloudProfileDto | null
  presetProvider?: CloudProviderId
  isDuplicate?: boolean
  onClose: () => void
  onSaved: (profile: CloudProfileDto, activated: boolean) => void
}

function normalizeUrlCompare(raw: string): string {
  return raw.trim().replace(/\/+$/, '').toLowerCase()
}

export function CloudProfileModal({
  profile,
  presetProvider,
  isDuplicate = false,
  onClose,
  onSaved,
}: CloudProfileModalProps) {
  const initialProvider: CloudProviderId = profile?.provider ?? presetProvider ?? 'comfy-cloud'
  const preset = CLOUD_PRESETS[initialProvider]
  const isEdit = profile !== null && !isDuplicate

  const [provider, setProvider] = useState<CloudProviderId>(initialProvider)
  const [name, setName] = useState(() => (
    profile === null
      ? preset.name
      : isDuplicate ? `${profile.name} (副本)` : profile.name
  ))
  const [endpoint, setEndpoint] = useState(() => profile?.endpoint ?? preset.endpoint)
  const [authMode, setAuthMode] = useState<CloudAuthMode>(() => profile?.authMode ?? 'env')
  const [apiKeyEnv, setApiKeyEnv] = useState(() => profile?.apiKeyEnv ?? preset.apiKeyEnv)
  const [apiKey, setApiKey] = useState('')
  const [apiPrefix, setApiPrefix] = useState(() => profile?.apiPrefix ?? preset.apiPrefix)
  const [authHeader, setAuthHeader] = useState(() => profile?.authHeader ?? preset.authHeader)
  const [authScheme, setAuthScheme] = useState(() => profile?.authScheme ?? preset.authScheme)
  const [wsTokenParam, setWsTokenParam] = useState(() => profile?.wsTokenParam ?? preset.wsTokenParam)
  const [rhAppId, setRhAppId] = useState(() => profile?.runninghub?.defaultAppId ?? '')
  const [rhPollMs, setRhPollMs] = useState(() => String(profile?.runninghub?.pollIntervalMs ?? 2000))
  const [showAdv, setShowAdv] = useState(initialProvider === 'runninghub')
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<CloudTestResultDto | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const endpointChanged = isEdit
    && profile !== null
    && normalizeUrlCompare(endpoint) !== normalizeUrlCompare(profile.endpoint)
  const needsFreshInlineKey = isEdit
    && profile?.authMode === 'inline'
    && profile.hasApiKey
    && authMode === 'inline'
    && endpointChanged
    && apiKey.trim() === ''

  const switchProvider = (next: CloudProviderId): void => {
    setProvider(next)
    setTestResult(null)
    if (!isEdit) {
      const p = CLOUD_PRESETS[next]
      setName(p.name)
      setEndpoint(p.endpoint)
      setApiPrefix(p.apiPrefix)
      setAuthHeader(p.authHeader)
      setAuthScheme(p.authScheme)
      setWsTokenParam(p.wsTokenParam)
      setApiKeyEnv(p.apiKeyEnv)
      if (next === 'runninghub') setShowAdv(true)
    }
  }

  const buildDraft = (activate: boolean): CloudProfileUpsertInput => {
    const poll = Number(rhPollMs)
    const draft: CloudProfileUpsertInput = {
      ...(isEdit && profile ? { id: profile.id } : {}),
      name: name.trim(),
      provider,
      endpoint: endpoint.trim(),
      apiPrefix: apiPrefix.trim(),
      authHeader: authHeader.trim(),
      authScheme: authScheme.trim(),
      wsTokenParam: wsTokenParam.trim(),
      activate,
    }
    if (authMode === 'env') {
      draft.apiKeyEnv = apiKeyEnv.trim()
      draft.apiKey = ''
    } else if (authMode === 'inline') {
      draft.apiKeyEnv = ''
      if (apiKey.trim() !== '') draft.apiKey = apiKey.trim()
      else if (!isEdit) draft.apiKey = ''
    } else {
      draft.apiKeyEnv = ''
      draft.apiKey = ''
    }
    if (provider === 'runninghub') {
      draft.runninghub = {
        ...(rhAppId.trim() !== '' ? { defaultAppId: rhAppId.trim() } : {}),
        ...(Number.isFinite(poll) && poll >= 500 ? { pollIntervalMs: Math.round(poll) } : {}),
      }
    }
    return draft
  }

  const handleTest = async (): Promise<void> => {
    setError('')
    setTesting(true)
    setTestResult(null)
    try {
      const draft = buildDraft(false)
      const res = await api.testCloudProfile({
        ...(isEdit && profile ? { id: profile.id } : {}),
        provider: draft.provider,
        endpoint: draft.endpoint,
        ...(draft.apiKey !== undefined ? { apiKey: draft.apiKey } : {}),
        ...(draft.apiKeyEnv !== undefined ? { apiKeyEnv: draft.apiKeyEnv } : {}),
        apiPrefix: draft.apiPrefix,
        authHeader: draft.authHeader,
        authScheme: draft.authScheme,
        wsTokenParam: draft.wsTokenParam,
      })
      setTestResult(res)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setTesting(false)
    }
  }

  const handleSubmit = async (activate: boolean): Promise<void> => {
    setError('')
    setSaving(true)
    try {
      const res = await api.saveCloudProfile(buildDraft(activate))
      onSaved(res.profile, activate)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={isEdit ? '编辑云端档案' : '新建云端档案'}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex max-h-[88vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl border border-[var(--at-border-strong)] bg-[var(--at-surface)] text-xs text-[var(--at-ink)] shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--at-border)] px-4 py-3">
          <span className="text-sm font-semibold">{isEdit ? '编辑云端档案' : '新建云端档案'}</span>
          <button
            type="button"
            aria-label="关闭弹窗"
            onClick={onClose}
            className="rounded-lg p-1 text-[var(--at-ink-muted)] hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          {/* Provider */}
          <div className="space-y-1">
            <span className="text-[var(--at-ink-secondary)]">云端服务商</span>
            <div className="grid grid-cols-3 gap-1.5">
              {(['comfy-cloud', 'runninghub', 'custom-comfy'] as const).map(item => (
                <button
                  key={item}
                  type="button"
                  onClick={() => switchProvider(item)}
                  className={`rounded-lg border px-2 py-1.5 text-[11px] font-medium transition ${
                    provider === item
                      ? 'border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] text-[var(--at-accent)]'
                      : 'border-[var(--at-border-strong)] bg-[var(--at-elevated)] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]'
                  }`}
                >
                  {providerLabel(item)}
                </button>
              ))}
            </div>
          </div>

          <label className="block space-y-1">
            <span className="text-[var(--at-ink-secondary)]">档案名称</span>
            <input
              type="text"
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder="例如：我的 4090 云端"
              className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-2 text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-[var(--at-ink-secondary)]">云端地址（Endpoint）</span>
            <input
              type="url"
              value={endpoint}
              onChange={e => setEndpoint(e.target.value)}
              placeholder="https://cloud.comfy.org"
              className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-2 font-mono text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
            />
          </label>

          {/* Auth mode */}
          <div className="space-y-1">
            <span className="text-[var(--at-ink-secondary)]">鉴权方式</span>
            <div className="grid grid-cols-3 gap-1.5">
              {([
                ['env', '环境变量（推荐）'],
                ['inline', '直接填写 Key'],
                ['none', '无鉴权'],
              ] as const).map(([m, label]) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setAuthMode(m)}
                  className={`rounded-lg border px-2 py-1.5 text-[11px] font-medium transition ${
                    authMode === m
                      ? 'border-[var(--at-accent-border)] bg-[var(--at-accent-soft)] text-[var(--at-accent)]'
                      : 'border-[var(--at-border-strong)] bg-[var(--at-elevated)] text-[var(--at-ink-secondary)] hover:text-[var(--at-ink)]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {authMode === 'env' && (
            <label className="block space-y-1">
              <span className="text-[var(--at-ink-secondary)]">环境变量名（需以 CWB_ / COMFY_ / COMFYUI_ / RUNNINGHUB_ 开头）</span>
              <input
                type="text"
                value={apiKeyEnv}
                onChange={e => setApiKeyEnv(e.target.value)}
                placeholder="COMFY_CLOUD_API_KEY"
                className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-2 font-mono text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
              />
            </label>
          )}

          {authMode === 'inline' && (
            <label className="block space-y-1">
              <span className="flex items-center justify-between text-[var(--at-ink-secondary)]">
                <span>API Key</span>
                <span className="font-mono text-[10px] text-[var(--at-ink-muted)]">
                  {needsFreshInlineKey
                    ? '地址已变更 · 需重新填写 Key'
                    : isEdit && profile?.hasApiKey
                      ? `已保存 (${profile.apiKeyMasked}) · 留空保留`
                      : '将加密/受限落盘'}
                </span>
              </span>
              <input
                type="password"
                value={apiKey}
                onChange={e => setApiKey(e.target.value)}
                placeholder={isEdit ? '留空保持原有密钥' : 'sk-... / rh-...'}
                className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-2.5 py-2 font-mono text-[var(--at-ink)] outline-none focus:border-[var(--at-accent)]"
              />
            </label>
          )}

          {/* Advanced */}
          <div>
            <button
              type="button"
              onClick={() => setShowAdv(v => !v)}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--at-ink-secondary)] hover:text-[var(--at-accent)]"
            >
              {showAdv ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              高级协议参数{provider === 'runninghub' ? '与 RunningHub 设置' : ''}
            </button>
            {showAdv && (
              <div className="mt-2 grid grid-cols-2 gap-2.5 rounded-xl border border-[var(--at-border)] bg-[var(--at-elevated)] p-3">
                <label className="block space-y-1">
                  <span className="text-[11px] text-[var(--at-ink-secondary)]">API 前缀</span>
                  <input
                    type="text"
                    value={apiPrefix}
                    onChange={e => setApiPrefix(e.target.value)}
                    placeholder="/api"
                    className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2 py-1.5 font-mono text-[11px] outline-none focus:border-[var(--at-accent)]"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] text-[var(--at-ink-secondary)]">WS Token 参数名</span>
                  <input
                    type="text"
                    value={wsTokenParam}
                    onChange={e => setWsTokenParam(e.target.value)}
                    placeholder="token"
                    className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2 py-1.5 font-mono text-[11px] outline-none focus:border-[var(--at-accent)]"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] text-[var(--at-ink-secondary)]">鉴权请求头</span>
                  <input
                    type="text"
                    value={authHeader}
                    onChange={e => setAuthHeader(e.target.value)}
                    placeholder="X-API-Key / Authorization"
                    className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2 py-1.5 font-mono text-[11px] outline-none focus:border-[var(--at-accent)]"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-[11px] text-[var(--at-ink-secondary)]">鉴权前缀 Scheme</span>
                  <input
                    type="text"
                    value={authScheme}
                    onChange={e => setAuthScheme(e.target.value)}
                    placeholder="Bearer（可留空）"
                    className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2 py-1.5 font-mono text-[11px] outline-none focus:border-[var(--at-accent)]"
                  />
                </label>
                {provider === 'runninghub' && (
                  <>
                    <label className="block space-y-1">
                      <span className="text-[11px] text-[var(--at-ink-secondary)]">默认 WebApp ID</span>
                      <input
                        type="text"
                        value={rhAppId}
                        onChange={e => setRhAppId(e.target.value)}
                        placeholder="选填，模板未绑定时兜底"
                        className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2 py-1.5 font-mono text-[11px] outline-none focus:border-[var(--at-accent)]"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-[11px] text-[var(--at-ink-secondary)]">轮询间隔 (ms)</span>
                      <input
                        type="number"
                        min={500}
                        max={30000}
                        value={rhPollMs}
                        onChange={e => setRhPollMs(e.target.value)}
                        className="w-full rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-surface)] px-2 py-1.5 font-mono text-[11px] outline-none focus:border-[var(--at-accent)]"
                      />
                    </label>
                  </>
                )}
              </div>
            )}
          </div>

          {testResult && (
            <div
              className={`rounded-lg px-3 py-2 text-[11px] ${
                testResult.ok
                  ? 'border border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'border border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
              }`}
            >
              {testResult.ok ? '✓ ' : '✗ '}
              {testResult.detail}（{testResult.latencyMs}ms
              {typeof testResult.modelCount === 'number' ? ` · ${testResult.modelCount} 模型` : ''}）
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-700 dark:text-rose-300">
              {error}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-[var(--at-border)] px-4 py-3">
          <button
            type="button"
            disabled={testing || saving || needsFreshInlineKey}
            onClick={() => void handleTest()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--at-border-strong)] bg-[var(--at-elevated)] px-3 py-1.5 text-[11px] font-medium text-[var(--at-ink)] hover:border-[var(--at-accent-border)] hover:text-[var(--at-accent)] disabled:opacity-45"
          >
            {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <PlugZap className="h-3.5 w-3.5" />}
            测试连接
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={saving || needsFreshInlineKey}
              onClick={() => void handleSubmit(false)}
              className="rounded-lg border border-[var(--at-border-strong)] px-3 py-1.5 text-[11px] font-medium text-[var(--at-ink-secondary)] hover:bg-[var(--at-hover)] hover:text-[var(--at-ink)] disabled:opacity-45"
            >
              仅保存
            </button>
            <button
              type="button"
              disabled={saving || needsFreshInlineKey}
              onClick={() => void handleSubmit(true)}
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--at-accent)] px-3.5 py-1.5 text-[11px] font-semibold text-[var(--at-accent-fg)] hover:bg-[var(--at-accent-hover)] disabled:opacity-45"
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
              保存并切换
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
