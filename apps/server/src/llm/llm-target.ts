const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

/**
 * Canonicalize an LLM endpoint before comparing it with the endpoint a saved
 * credential belongs to. Plain HTTP is accepted only for an explicit loopback
 * relay; remote endpoints must use HTTPS.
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
