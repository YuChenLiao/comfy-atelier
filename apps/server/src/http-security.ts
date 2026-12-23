import { BadRequestException } from '@nestjs/common'
import type { NextFunction, Request, Response } from 'express'
import type { NestExpressApplication } from '@nestjs/platform-express'
import { isLoopbackHostname } from './llm-target.js'

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function assertUuid(value: string, label = 'id'): string {
  const clean = typeof value === 'string' ? value.trim() : ''
  if (!UUID_RE.test(clean)) {
    throw new BadRequestException(`${label} 不是合法的 UUID`)
  }
  return clean
}

const DEFAULT_ALLOWED_ORIGINS = ['http://127.0.0.1:5173', 'http://localhost:5173']

function parseLoopbackHost(hostHeader: string | undefined, protocol: 'http:' | 'https:' = 'http:'): URL | null {
  if (!hostHeader) return null
  const trimmed = hostHeader.trim()
  if (!trimmed || /[\s/@?#\\]/.test(trimmed)) return null
  try {
    const url = new URL(`${protocol}//${trimmed}`)
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null
    return isLoopbackHostname(url.hostname) ? url : null
  } catch {
    return null
  }
}

export function isSameLoopbackOrigin(
  originHeader: string,
  hostHeader: string | undefined,
  expectedProtocol: 'http:' | 'https:' = 'http:',
): boolean {
  const trimmedOrigin = originHeader.trim()
  if (!trimmedOrigin || !hostHeader) return false
  try {
    const originUrl = new URL(trimmedOrigin)
    if (originUrl.origin !== trimmedOrigin) return false
    if (originUrl.protocol !== expectedProtocol) return false
    if (!isLoopbackHostname(originUrl.hostname)) return false
    const hostUrl = parseLoopbackHost(hostHeader, expectedProtocol)
    if (!hostUrl) return false
    return originUrl.host.toLowerCase() === hostUrl.host.toLowerCase()
  } catch {
    return false
  }
}

export function resolveAllowedOrigins(raw = process.env.ATELIER_ALLOWED_ORIGINS): Set<string> {
  const configured = raw?.split(',').map(value => value.trim()).filter(Boolean) ?? []
  const candidates = configured.length > 0 ? configured : DEFAULT_ALLOWED_ORIGINS
  const allowed = new Set<string>()
  for (const candidate of candidates) {
    try {
      const url = new URL(candidate)
      if (url.protocol === 'http:' || url.protocol === 'https:') allowed.add(url.origin.toLowerCase())
    } catch {
      // Ignore malformed entries rather than widening the allowlist.
    }
  }
  return allowed
}

/**
 * Reject untrusted browser origins on the server itself (not just by relying
 * on browsers to enforce CORS). Requests without an Origin header are local
 * tools/tests and stay allowed; the backend is still bound to loopback.
 */
export function applyHttpSecurity(app: NestExpressApplication): void {
  const allowedOrigins = resolveAllowedOrigins()
  app.use((req: Request, res: Response, next: NextFunction) => {
    const expectedProtocol: 'http:' | 'https:' = req.protocol === 'https' ? 'https:' : 'http:'
    // Block DNS-rebinding style requests that reach loopback with a foreign or malformed Host header.
    if (!parseLoopbackHost(req.headers.host, expectedProtocol)) {
      res.status(403).json({ statusCode: 403, error: 'Forbidden', message: 'Host 不指向本机回环地址' })
      return
    }
    const origin = req.headers.origin
    if (origin) {
      const normalizedOrigin = origin.trim().toLowerCase()
      if (!allowedOrigins.has(normalizedOrigin) && !isSameLoopbackOrigin(origin, req.headers.host, expectedProtocol)) {
        res.status(403).json({ statusCode: 403, error: 'Forbidden', message: 'Origin 不在允许列表内' })
        return
      }
    }
    next()
  })
  app.enableCors({
    origin: [...allowedOrigins],
    credentials: false,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type'],
  })
}
