import crypto from 'node:crypto'
import { BadRequestException } from '@nestjs/common'
import type { OpenAiCompatProfileDto, OpenAiCompatProfileInput } from '@atelier/shared'
import {
  assertCredentialUrlBinding,
  isLoopbackBaseUrl,
  normalizeBaseUrl,
  resolvePairedCredential,
} from '../llm-target.js'
import { maskKey } from './settings-parsers.js'

export interface StoredOpenAiProfile {
  id: string
  name: string
  baseUrl: string
  apiKey: string
  defaultModel?: string
  allowNoKey?: boolean
}

export interface ResolvedOpenAiProfilesResult {
  /** Runtime profiles (may include env DEEPSEEK_API_KEY fallback on default profile). */
  profiles: StoredOpenAiProfile[]
  /** DB-only profiles (never hydrated with env keys; safe to persist back to DB). */
  storedProfiles: StoredOpenAiProfile[]
  activeProfile: StoredOpenAiProfile
  activeProfileId: string
  activeSource: 'env' | 'db' | 'none'
  publicProfiles: OpenAiCompatProfileDto[]
  hasPersistedProfiles: boolean
}

const MAX_OPENAI_PROFILES = 20
const MAX_PROFILE_NAME_LEN = 60
const PROFILE_ID_RE = /^[a-zA-Z0-9_-]{1,48}$/

export function inferOpenAiProfileName(baseUrl: string): string {
  const lower = baseUrl.toLowerCase()
  if (lower.includes('deepseek.com')) return 'DeepSeek'
  if (lower.includes('openrouter.ai')) return 'OpenRouter'
  if (lower.includes('siliconflow.cn')) return '硅基流动'
  if (lower.includes(':11434')) return 'Ollama (本地)'
  if (lower.includes(':1234')) return 'LM Studio'
  try {
    const host = new URL(baseUrl).hostname
    if (host) return host
  } catch {
    // fallback below
  }
  return 'OpenAI 兼容'
}

export function isOfficialDeepSeekUrl(baseUrl: string | undefined): boolean {
  if (!baseUrl) return true
  try {
    const host = new URL(baseUrl).hostname.toLowerCase()
    return host === 'api.deepseek.com' || host.endsWith('.deepseek.com')
  } catch {
    return false
  }
}

function parseStoredProfiles(raw: unknown): StoredOpenAiProfile[] {
  if (!Array.isArray(raw)) return []
  const out: StoredOpenAiProfile[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const rec = item as Record<string, unknown>
    const id = typeof rec.id === 'string' ? rec.id.trim() : ''
    const baseUrl = typeof rec.baseUrl === 'string' ? rec.baseUrl.trim().replace(/\/+$/, '') : ''
    if (!id || !baseUrl || seen.has(id)) continue
    seen.add(id)
    const name = typeof rec.name === 'string' && rec.name.trim()
      ? rec.name.trim().slice(0, MAX_PROFILE_NAME_LEN)
      : inferOpenAiProfileName(baseUrl)
    const apiKey = typeof rec.apiKey === 'string' ? rec.apiKey.trim() : ''
    const defaultModel = typeof rec.defaultModel === 'string' && rec.defaultModel.trim()
      ? rec.defaultModel.trim()
      : undefined
    const allowNoKey = rec.allowNoKey === true && isLoopbackBaseUrl(baseUrl)
    out.push({
      id,
      name,
      baseUrl,
      apiKey,
      ...(defaultModel ? { defaultModel } : {}),
      ...(allowNoKey ? { allowNoKey: true } : {}),
    })
  }
  return out
}

function canonicalUrlLoose(raw: string): string {
  try {
    return normalizeBaseUrl(raw)
  } catch {
    return raw.trim().replace(/\/+$/, '')
  }
}

export function resolveOpenAiProfiles(input: {
  dbProfilesRaw: unknown
  dbActiveId: string
  dbDsKey: string
  dbDsUrl: string
  envDsKey: string
  envDsUrl: string
}): ResolvedOpenAiProfilesResult {
  const persisted = parseStoredProfiles(input.dbProfilesRaw)
  const canonicalEnvUrl = canonicalUrlLoose(input.envDsUrl)

  if (persisted.length > 0) {
    const profiles = persisted.map(p => {
      const canUseEnv = p.id === 'default' && p.apiKey === '' && p.allowNoKey !== true
        && canonicalUrlLoose(p.baseUrl) === canonicalEnvUrl && input.envDsKey !== ''
      return canUseEnv ? { ...p, apiKey: input.envDsKey } : p
    })
    const activeProfile = profiles.find(p => p.id === input.dbActiveId) ?? profiles[0]!
    const persistedActive = persisted.find(p => p.id === activeProfile.id)!
    const activeSource: 'env' | 'db' | 'none' = persistedActive.apiKey !== ''
      ? 'db'
      : activeProfile.apiKey !== ''
        ? 'env'
        : 'none'
    const publicProfiles: OpenAiCompatProfileDto[] = profiles.map((p, idx) => {
      const orig = persisted[idx]!
      const src: 'env' | 'db' | 'none' = orig.apiKey !== '' ? 'db' : p.apiKey !== '' ? 'env' : 'none'
      return {
        id: p.id,
        name: p.name,
        baseUrl: p.baseUrl,
        hasApiKey: p.apiKey !== '',
        apiKeyHint: maskKey(p.apiKey),
        ...(p.defaultModel ? { defaultModel: p.defaultModel } : {}),
        ...(p.allowNoKey ? { allowNoKey: true } : {}),
        source: src,
      }
    })
    return {
      profiles,
      storedProfiles: persisted,
      activeProfile,
      activeProfileId: activeProfile.id,
      activeSource,
      publicProfiles,
      hasPersistedProfiles: true,
    }
  }

  const paired = resolvePairedCredential({
    dbKey: input.dbDsKey,
    dbUrl: input.dbDsUrl,
    envKey: input.envDsKey,
    envUrl: canonicalEnvUrl,
  })
  const fallbackProfile: StoredOpenAiProfile = {
    id: 'default',
    name: inferOpenAiProfileName(paired.baseUrl),
    baseUrl: paired.baseUrl,
    apiKey: paired.apiKey,
    ...(isLoopbackBaseUrl(paired.baseUrl) && paired.apiKey === '' ? { allowNoKey: true } : {}),
  }
  const storedFallbackProfile: StoredOpenAiProfile = {
    id: 'default',
    name: fallbackProfile.name,
    baseUrl: paired.baseUrl,
    apiKey: input.dbDsKey,
    ...(fallbackProfile.allowNoKey ? { allowNoKey: true } : {}),
  }
  const activeSource: 'env' | 'db' | 'none' = input.dbDsKey
    ? 'db'
    : input.envDsKey
      ? 'env'
      : 'none'
  return {
    profiles: [fallbackProfile],
    storedProfiles: [storedFallbackProfile],
    activeProfile: fallbackProfile,
    activeProfileId: 'default',
    activeSource,
    publicProfiles: [
      {
        id: fallbackProfile.id,
        name: fallbackProfile.name,
        baseUrl: fallbackProfile.baseUrl,
        hasApiKey: fallbackProfile.apiKey !== '',
        apiKeyHint: maskKey(fallbackProfile.apiKey),
        ...(fallbackProfile.allowNoKey ? { allowNoKey: true } : {}),
        source: activeSource,
      },
    ],
    hasPersistedProfiles: false,
  }
}

export function validateAndMergeOpenAiProfiles(input: {
  incoming: OpenAiCompatProfileInput[]
  existing: StoredOpenAiProfile[]
  activeProfileIdInput?: string
  currentActiveProfileId: string
}): {
  profiles: StoredOpenAiProfile[]
  activeProfileId: string
  activeProfile: StoredOpenAiProfile
} {
  const { incoming, existing, activeProfileIdInput, currentActiveProfileId } = input
  if (!Array.isArray(incoming) || incoming.length === 0) {
    throw new BadRequestException('至少需要保留 1 个 OpenAI 兼容配置')
  }
  if (incoming.length > MAX_OPENAI_PROFILES) {
    throw new BadRequestException(`OpenAI 兼容配置数量不能超过 ${MAX_OPENAI_PROFILES} 个`)
  }

  const existingById = new Map(existing.map(p => [p.id, p]))
  const seenIds = new Set<string>()
  const merged: StoredOpenAiProfile[] = []

  for (const item of incoming) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new BadRequestException('配置项格式无效')
    }
    const rawId = typeof item.id === 'string' ? item.id.trim() : ''
    const id = rawId || `oai_${crypto.randomBytes(4).toString('hex')}`
    if (!PROFILE_ID_RE.test(id)) {
      throw new BadRequestException(`无效的配置 ID：${id}`)
    }
    if (seenIds.has(id)) {
      throw new BadRequestException(`配置 ID 重复：${id}`)
    }
    seenIds.add(id)

    const name = typeof item.name === 'string' ? item.name.trim() : ''
    if (!name || name.length > MAX_PROFILE_NAME_LEN) {
      throw new BadRequestException(`配置名称不能为空且不能超过 ${MAX_PROFILE_NAME_LEN} 个字符`)
    }

    let normalizedUrl: string
    try {
      normalizedUrl = normalizeBaseUrl(item.baseUrl)
    } catch (err) {
      throw new BadRequestException(`配置「${name}」Base URL 无效：${err instanceof Error ? err.message : String(err)}`)
    }

    const loopback = isLoopbackBaseUrl(normalizedUrl)
    if (item.allowNoKey === true && !loopback) {
      throw new BadRequestException(`配置「${name}」：仅本机回环地址（127.0.0.1 / localhost）允许免 API Key`)
    }

    const prev = existingById.get(id)
    const providedKey = typeof item.apiKey === 'string' ? item.apiKey.trim() : ''
    const clearKey = item.clearApiKey === true

    if (prev && prev.apiKey !== '') {
      let prevUrl = ''
      try {
        prevUrl = normalizeBaseUrl(prev.baseUrl)
      } catch {
        prevUrl = ''
      }
      try {
        assertCredentialUrlBinding({
          hasSavedKey: true,
          savedUrl: prevUrl,
          nextUrl: normalizedUrl,
          providedKey,
          allowEmptyKey: clearKey,
          errorMessage: `配置「${name}」更换 Base URL 时必须同时填写新的 API Key（或勾选清空旧 Key）`,
        })
      } catch (err) {
        throw new BadRequestException(err instanceof Error ? err.message : String(err))
      }
    }

    const nextApiKey = providedKey !== ''
      ? providedKey
      : clearKey
        ? ''
        : (prev?.apiKey ?? '')
    const defaultModel = typeof item.defaultModel === 'string' && item.defaultModel.trim()
      ? item.defaultModel.trim()
      : undefined
    const allowNoKey = loopback && (item.allowNoKey === true || nextApiKey === '')

    merged.push({
      id,
      name,
      baseUrl: normalizedUrl,
      apiKey: nextApiKey,
      ...(defaultModel ? { defaultModel } : {}),
      ...(allowNoKey ? { allowNoKey: true } : {}),
    })
  }

  const requestedActive = typeof activeProfileIdInput === 'string' && activeProfileIdInput.trim()
    ? activeProfileIdInput.trim()
    : currentActiveProfileId
  const activeProfile = merged.find(p => p.id === requestedActive) ?? merged[0]!
  if (activeProfileIdInput && activeProfileIdInput.trim() !== '' && !merged.some(p => p.id === activeProfileIdInput.trim())) {
    throw new BadRequestException(`指定的激活配置不存在：${activeProfileIdInput}`)
  }

  return {
    profiles: merged,
    activeProfileId: activeProfile.id,
    activeProfile,
  }
}

export function validateLegacyProviderUrls(input: {
  includeDeepSeek: boolean
  deepseekBaseUrl?: string
  deepseekApiKey?: string
  geminiBaseUrl?: string
  geminiApiKey?: string
  currentDeepSeekUrl: string
  currentDeepSeekKey: string
  currentGeminiUrl: string
  currentGeminiKey: string
}): Partial<Record<'deepseekBaseUrl' | 'geminiBaseUrl', string>> {
  const normalizedUrls: Partial<Record<'deepseekBaseUrl' | 'geminiBaseUrl', string>> = {}
  const checks = [
    ...(input.includeDeepSeek
      ? [{
          label: 'DeepSeek',
          urlKey: 'deepseekBaseUrl' as const,
          rawUrl: input.deepseekBaseUrl,
          rawKey: input.deepseekApiKey,
          currentUrl: input.currentDeepSeekUrl,
          currentKey: input.currentDeepSeekKey,
        }]
      : []),
    {
      label: 'Gemini',
      urlKey: 'geminiBaseUrl' as const,
      rawUrl: input.geminiBaseUrl,
      rawKey: input.geminiApiKey,
      currentUrl: input.currentGeminiUrl,
      currentKey: input.currentGeminiKey,
    },
  ]

  for (const check of checks) {
    const hasNewKey = typeof check.rawKey === 'string' && check.rawKey.trim() !== ''
    if (hasNewKey && (typeof check.rawUrl !== 'string' || check.rawUrl.trim() === '')) {
      throw new BadRequestException(`${check.label} 保存 API Key 时必须同时提交 Base URL`)
    }
    if (typeof check.rawUrl !== 'string' || check.rawUrl.trim() === '') continue
    let normalized: string
    try {
      normalized = normalizeBaseUrl(check.rawUrl)
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err))
    }
    normalizedUrls[check.urlKey] = normalized
    let currentNormalized = ''
    try {
      currentNormalized = normalizeBaseUrl(check.currentUrl)
    } catch {
      currentNormalized = ''
    }
    try {
      assertCredentialUrlBinding({
        hasSavedKey: check.currentKey !== '',
        savedUrl: currentNormalized,
        nextUrl: normalized,
        providedKey: check.rawKey,
        errorMessage: `${check.label} 更换 Base URL 时必须同时填写新的 API Key`,
      })
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err))
    }
  }
  return normalizedUrls
}

export function syncLegacyDeepSeekToProfiles(
  storedProfiles: StoredOpenAiProfile[],
  targetId: string,
  nextUrl: string | undefined,
  nextKey: string | undefined,
): StoredOpenAiProfile[] {
  return storedProfiles.map(p => {
    if (p.id !== targetId) return p
    const baseUrl = nextUrl ?? p.baseUrl
    const apiKey = nextKey ?? p.apiKey
    const allowNoKey = isLoopbackBaseUrl(baseUrl) && (p.allowNoKey === true || apiKey === '')
    return {
      id: p.id,
      name: p.name,
      baseUrl,
      apiKey,
      ...(p.defaultModel ? { defaultModel: p.defaultModel } : {}),
      ...(allowNoKey ? { allowNoKey: true } : {}),
    }
  })
}
