export class ApiError extends Error {
  readonly status: number
  readonly data?: Record<string, unknown>

  constructor(status: number, message: string, data?: Record<string, unknown>) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    if (data !== undefined) this.data = data
  }
}

export async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const isForm = init?.body instanceof FormData
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(isForm ? {} : { 'Content-Type': 'application/json' }),
      ...(init?.headers ?? {}),
    },
  })
  const text = await res.text().catch(() => '')
  let parsed: Record<string, unknown> | undefined
  if (text) {
    try {
      const raw: unknown = JSON.parse(text)
      if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
        parsed = raw as Record<string, unknown>
      }
      if (res.ok) return raw as T
    } catch {
      if (res.ok) return undefined as unknown as T
    }
  } else if (res.ok) {
    return undefined as unknown as T
  }

  let message = text || `HTTP ${res.status}`
  if (parsed) {
    const rawMsg = parsed.message
    if (Array.isArray(rawMsg) && rawMsg.length > 0) {
      message = rawMsg.map(String).join('; ')
    } else if (typeof rawMsg === 'string' && rawMsg.trim() !== '') {
      message = rawMsg
    } else if (typeof parsed.error === 'string' && parsed.error.trim() !== '') {
      message = parsed.error
    }
  }
  throw new ApiError(res.status, message, parsed)
}
