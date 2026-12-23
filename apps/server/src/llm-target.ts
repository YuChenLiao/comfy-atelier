export const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

export function isLoopbackHostname(hostname: string | undefined): boolean {
  return typeof hostname === 'string' && LOOPBACK_HOSTS.has(hostname.toLowerCase())
}

export function isLoopbackBaseUrl(raw: string | undefined): boolean {
  if (typeof raw !== 'string' || raw.trim() === '') return false
  try {
    const normalized = normalizeBaseUrl(raw)
    return isLoopbackHostname(new URL(normalized).hostname)
  } catch {
    return false
  }
}

/**
 * Canonicalize an LLM or Cloud HTTP(S) endpoint before comparing it with the
 * endpoint a saved credential belongs to. Plain HTTP is accepted only for an
 * explicit loopback relay; remote endpoints must use HTTPS.
 */
export function normalizeBaseUrl(raw: string | undefined, fallback?: string): string {
  const value = raw?.trim() || fallback?.trim() || ''
  if (value === '') throw new Error('Base URL 不能为空')

  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new Error('Base URL 格式无效')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Base URL 只支持 HTTP(S)')
  }
  if (parsed.protocol === 'http:' && !LOOPBACK_HOSTS.has(parsed.hostname)) {
    throw new Error('远程 Base URL 必须使用 HTTPS')
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error('Base URL 不能包含用户名或密码')
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    throw new Error('Base URL 不能包含查询参数或锚点')
  }

  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`
}

/**
 * Normalize a Gemini endpoint for `@google/genai`, stripping trailing slashes
 * and any `/v1beta` or `/v1` suffix that the SDK appends itself.
 */
export function normalizeGeminiBaseUrl(raw?: string): string {
  const trimmed = raw?.trim()
  if (!trimmed) return 'https://generativelanguage.googleapis.com'
  return trimmed.replace(/\/+$/, '').replace(/\/(v1beta|v1)$/i, '')
}

export function normalizeCustomGeminiBaseUrl(raw?: string): string | undefined {
  const normalized = normalizeGeminiBaseUrl(raw)
  return normalized === 'https://generativelanguage.googleapis.com' ? undefined : normalized
}

/**
 * Pair a DB-stored credential strictly with its DB-stored URL, and an
 * environment credential strictly with its environment URL (never allowing a
 * previously saved DB URL to hijack an env key).
 */
export function resolvePairedCredential(input: {
  dbKey: string
  dbUrl: string
  envKey: string
  envUrl: string
}): { apiKey: string; baseUrl: string } {
  const useDb = input.dbKey !== ''
  return {
    apiKey: useDb ? input.dbKey : input.envKey,
    baseUrl: useDb ? input.dbUrl : input.envKey !== '' ? input.envUrl : input.dbUrl,
  }
}

/**
 * Enforce URL + Key paired binding: changing the target URL when a saved key
 * would otherwise be reused MUST provide a fresh non-empty API key (unless the
 * caller explicitly clears the key or switches to an env var).
 */
export function assertCredentialUrlBinding(input: {
  hasSavedKey: boolean
  savedUrl: string
  nextUrl: string
  providedKey?: string
  allowEmptyKey?: boolean
  errorMessage?: string
}): void {
  if (!input.hasSavedKey) return
  if (input.nextUrl === input.savedUrl) return
  const hasFreshKey = typeof input.providedKey === 'string' && input.providedKey.trim() !== ''
  if (hasFreshKey || input.allowEmptyKey) return
  throw new Error(input.errorMessage ?? '更换接口地址时必须同时重新填写 API Key')
}
