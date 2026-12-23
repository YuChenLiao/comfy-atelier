import type { OpenAiCompatProfileInput, PublicSettings } from '@atelier/shared'

export interface OpenAiProfileDraft {
  id: string
  name: string
  baseUrl: string
  savedBaseUrl: string
  hasSavedKey: boolean
  apiKeyHint: string
  apiKeyDraft: string
  clearApiKey: boolean
  defaultModel: string
  allowNoKey: boolean
  isNew?: boolean
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

export function normalizeUrlClient(raw: string): string {
  return raw.trim().replace(/\/+$/, '')
}

export function isLoopbackUrlClient(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return false
  try {
    const parsed = new URL(trimmed)
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:')
      && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())
      && parsed.username === ''
      && parsed.password === ''
      && parsed.search === ''
      && parsed.hash === ''
    )
  } catch {
    return false
  }
}

export function isOfficialDeepSeekUrlClient(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed) return true
  try {
    const host = new URL(trimmed).hostname.toLowerCase()
    return host === 'api.deepseek.com' || host.endsWith('.deepseek.com')
  } catch {
    return false
  }
}

export function createInitialOpenAiDrafts(settings: PublicSettings): {
  drafts: OpenAiProfileDraft[]
  activeId: string
} {
  const srcProfiles = settings.openaiProfiles && settings.openaiProfiles.length > 0
    ? settings.openaiProfiles
    : [{
        id: 'default',
        name: 'DeepSeek',
        baseUrl: settings.providers.deepseek.baseUrl ?? 'https://api.deepseek.com',
        hasApiKey: settings.providers.deepseek.hasApiKey,
        apiKeyHint: settings.providers.deepseek.apiKeyHint,
        defaultModel: settings.defaultProvider === 'deepseek' ? settings.defaultModel : undefined,
        allowNoKey: isLoopbackUrlClient(settings.providers.deepseek.baseUrl ?? '') && !settings.providers.deepseek.hasApiKey,
      }]

  const activeId = srcProfiles.some(p => p.id === settings.activeOpenaiProfileId)
    ? settings.activeOpenaiProfileId!
    : srcProfiles[0]!.id

  const drafts: OpenAiProfileDraft[] = srcProfiles.map(p => ({
    id: p.id,
    name: p.name,
    baseUrl: p.baseUrl,
    savedBaseUrl: p.baseUrl,
    hasSavedKey: p.hasApiKey,
    apiKeyHint: p.apiKeyHint,
    apiKeyDraft: '',
    clearApiKey: false,
    defaultModel: p.defaultModel ?? (p.id === activeId && settings.defaultProvider === 'deepseek' ? settings.defaultModel : ''),
    allowNoKey: Boolean(p.allowNoKey),
  }))

  return { drafts, activeId }
}

export function createBlankOpenAiDraft(existingNames: string[]): OpenAiProfileDraft {
  const suffix = Math.random().toString(36).slice(2, 8)
  const used = new Set(existingNames.map(n => n.trim()))
  let num = existingNames.length + 1
  while (used.has(`自定义配置 ${num}`)) num += 1
  return {
    id: `oai_${suffix}`,
    name: `自定义配置 ${num}`,
    baseUrl: 'http://127.0.0.1:11434/v1',
    savedBaseUrl: '',
    hasSavedKey: false,
    apiKeyHint: '',
    apiKeyDraft: '',
    clearApiKey: false,
    defaultModel: '',
    allowNoKey: true,
    isNew: true,
  }
}

export function profileNeedsFreshKey(draft: OpenAiProfileDraft): boolean {
  if (!draft.hasSavedKey || draft.clearApiKey) return false
  const urlChanged = normalizeUrlClient(draft.baseUrl) !== normalizeUrlClient(draft.savedBaseUrl)
  return urlChanged && draft.apiKeyDraft.trim() === ''
}

export function profileHasUsableCredential(draft: OpenAiProfileDraft): boolean {
  if (draft.apiKeyDraft.trim() !== '') return true
  if (draft.hasSavedKey && !draft.clearApiKey && normalizeUrlClient(draft.baseUrl) === normalizeUrlClient(draft.savedBaseUrl)) {
    return true
  }
  return isLoopbackUrlClient(draft.baseUrl) && (!draft.hasSavedKey || draft.clearApiKey || normalizeUrlClient(draft.baseUrl) === normalizeUrlClient(draft.savedBaseUrl))
}

export function buildOpenAiProfilesPayload(
  drafts: OpenAiProfileDraft[],
  activeId: string,
  activeDefaultModel: string,
): OpenAiCompatProfileInput[] {
  return drafts.map(d => {
    const loopback = isLoopbackUrlClient(d.baseUrl)
    const modelForProfile = d.id === activeId ? activeDefaultModel.trim() : d.defaultModel.trim()
    return {
      id: d.id,
      name: d.name.trim() || 'OpenAI 兼容',
      baseUrl: d.baseUrl.trim(),
      ...(d.apiKeyDraft.trim() ? { apiKey: d.apiKeyDraft.trim() } : {}),
      ...(d.clearApiKey ? { clearApiKey: true } : {}),
      ...(modelForProfile ? { defaultModel: modelForProfile } : {}),
      ...(loopback && (d.allowNoKey || d.clearApiKey || (!d.hasSavedKey && !d.apiKeyDraft.trim())) ? { allowNoKey: true } : {}),
    }
  })
}
