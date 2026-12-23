import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import express from 'express'
import type { NextFunction, Request, Response } from 'express'
import type { NestExpressApplication } from '@nestjs/platform-express'

const here = path.dirname(fileURLToPath(import.meta.url))
const isTsSourceDev = import.meta.url.endsWith('.ts')

export function resolveWebDistDir(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.ATELIER_SERVE_WEB === '0' || env.ATELIER_SERVE_WEB === 'false') return null
  const explicitOptIn = env.ATELIER_SERVE_WEB === '1' || env.ATELIER_SERVE_WEB === 'true'
  const configured = env.ATELIER_WEB_DIST?.trim()
  // During `pnpm dev` (running from `.ts` via tsx), do not accidentally serve a stale `apps/web/dist`
  // unless the user explicitly opts in via ATELIER_SERVE_WEB=1 or ATELIER_WEB_DIST.
  if (isTsSourceDev && !explicitOptIn && !configured) return null
  const repoRoot = path.resolve(here, '..', '..', '..')
  const candidate = configured
    ? (path.isAbsolute(configured) ? path.resolve(configured) : path.resolve(repoRoot, configured))
    : path.resolve(repoRoot, 'apps', 'web', 'dist')
  const indexHtml = path.join(candidate, 'index.html')
  if (!fs.existsSync(indexHtml)) return null
  return candidate
}

/**
 * Mounts compiled frontend assets (`apps/web/dist`) on the NestJS Express app
 * for single-process production runs (`pnpm build && pnpm start`).
 *
 * - Serves `/assets/*` with long immutable cache headers.
 * - Falls back non-API, non-asset GET/HEAD routes to `index.html` with `no-cache`.
 * - Never intercepts `/api` or `/api/*` (case-insensitive) so unknown API routes return 404 JSON.
 */
export function applyStaticWeb(app: NestExpressApplication, distDir: string | null = resolveWebDistDir()): boolean {
  if (!distDir) return false
  const resolvedDistDir = path.resolve(distDir)
  const indexHtml = path.join(resolvedDistDir, 'index.html')
  if (!fs.existsSync(indexHtml)) return false

  app.use(
    express.static(resolvedDistDir, {
      index: false,
      setHeaders: (res, filePath) => {
        const rel = path.relative(resolvedDistDir, filePath).replace(/\\/g, '/').toLowerCase()
        if (rel.startsWith('assets/')) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
        } else if (rel === 'index.html') {
          res.setHeader('Cache-Control', 'no-cache')
        }
      },
    }),
  )

  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      next()
      return
    }
    const lowerPath = (req.path || '/').toLowerCase()
    if (
      lowerPath === '/api'
      || lowerPath.startsWith('/api/')
      || lowerPath === '/assets'
      || lowerPath.startsWith('/assets/')
    ) {
      next()
      return
    }
    res.setHeader('Cache-Control', 'no-cache')
    res.sendFile(indexHtml, err => {
      if (err && !res.headersSent) {
        res.status(503).type('text/plain').send('Web UI temporarily unavailable')
      }
    })
  })

  return true
}
