import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { BadRequestException } from '@nestjs/common'
import {
  extOfMediaType,
  isMaterialRole,
  mediaTypeOf,
  parseRef,
} from 'agent-comfyui-workbench-core/materials'
import type { MaterialCollection, MaterialEntry, MaterialRole } from 'agent-comfyui-workbench-core/materials'
import type { materialCollections, materialEntries } from '../database/schema.js'
import { MAX_GEMINI_INLINE_BYTES } from '../media-utils.js'
import { isWithinRoot, resolveRealPathWithinRoot, writeFileAtomic } from '../workbench/fs-utils.js'

export { MAX_GEMINI_INLINE_BYTES }

export const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/
export const SAFE_SLOT_RE = /^[a-zA-Z0-9_-]{1,40}$/
export const MIN_IMAGE_BYTES = 32
export const MAX_IMAGE_BYTES = 16 * 1024 * 1024

const MAX_MATERIALIZED_FILES = 200
const MAX_MATERIALIZED_BYTES = 500 * 1024 * 1024

export function assertSafeId(value: string, label = 'id'): string {
  const clean = typeof value === 'string' ? value.trim() : ''
  if (!SAFE_ID_RE.test(clean)) {
    throw new BadRequestException(`无效的 ${label}：「${value}」（只允许字母、数字、下划线与连字符，上限 64 字符）`)
  }
  return clean
}

export function assertSafeSlot(value: string): string {
  const clean = typeof value === 'string' ? value.trim() : ''
  if (!SAFE_SLOT_RE.test(clean)) {
    throw new BadRequestException(`无效的图片槽位 slot：「${value}」（只允许字母、数字、下划线与连字符，上限 40 字符）`)
  }
  return clean
}

export function generateSafeId(prefix: string): string {
  const ts = Date.now().toString(36)
  const rand = crypto.randomBytes(3).toString('hex')
  return `${prefix}_${ts}_${rand}`
}

export function cleanStrings(list: readonly unknown[] | undefined, max = 40): string[] {
  if (!Array.isArray(list)) return []
  const out: string[] = []
  for (const item of list) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (trimmed === '' || out.includes(trimmed)) continue
    out.push(trimmed)
    if (out.length >= max) break
  }
  return out
}

export function normalizeRole(raw: unknown, fallback: MaterialRole = 'other'): MaterialRole {
  return isMaterialRole(raw) ? raw : fallback
}

export function validateImageBuffer(buffer: Buffer): { mediaType: string; ext: string } {
  if (buffer.length < MIN_IMAGE_BYTES) {
    throw new BadRequestException('图片内容为空或过小')
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    throw new BadRequestException(`单张图片不能超过 ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB`)
  }
  const mediaType = mediaTypeOf(buffer)
  if (!mediaType) {
    throw new BadRequestException('只支持 PNG / JPEG / WebP 格式图片')
  }
  return { mediaType, ext: extOfMediaType(mediaType) }
}

export function resolveInside(rootDir: string, relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, '/')
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized) || normalized.includes('..')) {
    throw new BadRequestException(`非法路径：${relativePath}`)
  }
  if (fs.existsSync(rootDir)) {
    const real = resolveRealPathWithinRoot(rootDir, normalized, { allowMissingLeaf: true })
    if (!real) {
      throw new BadRequestException(`路径越界：${relativePath}`)
    }
    return real
  }
  const base = path.resolve(rootDir)
  const full = path.resolve(base, normalized)
  if (!isWithinRoot(base, full)) {
    throw new BadRequestException(`路径越界：${relativePath}`)
  }
  return full
}

export function rowToMaterialEntry(row: typeof materialEntries.$inferSelect): MaterialEntry {
  const extra = row.extra && typeof row.extra === 'object' ? { ...row.extra } : {}
  if (typeof extra.updatedAt !== 'string') {
    extra.updatedAt = row.updatedAt.toISOString()
  }
  const out: MaterialEntry = {
    id: row.id,
    role: row.role,
    name: row.name,
    taxonomy: Array.isArray(row.taxonomy) && row.taxonomy.length > 0 ? row.taxonomy : ['默认分类'],
    tags: Array.isArray(row.tags) ? row.tags : [],
    media: Array.isArray(row.media) ? row.media : [],
    extra,
  }
  if (row.en) out.en = row.en
  if (row.subtitle) out.subtitle = row.subtitle
  if (row.description) out.description = row.description
  if (row.prompt) out.prompt = row.prompt
  if (row.negativePrompt) out.negativePrompt = row.negativePrompt
  if (row.adult === true) out.adult = true
  return out
}

export interface UploadedSlotImage {
  slot: string
  label: string
  buffer: Buffer
}

export interface CreatePersonalEntryPayload {
  id?: string
  role?: MaterialRole
  name: string
  en?: string
  subtitle?: string
  description?: string
  taxonomy?: string[]
  tags?: string[]
  prompt?: string
  negativePrompt?: string
  adult?: boolean
  extra?: Record<string, unknown>
  images?: UploadedSlotImage[]
  fromAssetId?: string
  fromAssetSlot?: string
  fromAssetLabel?: string
  fromMaterialRef?: string
  fromMaterialSlot?: string
}

export interface UpdatePersonalEntryPayload {
  role?: MaterialRole
  name?: string
  en?: string
  subtitle?: string
  description?: string
  taxonomy?: string[]
  tags?: string[]
  prompt?: string
  negativePrompt?: string
  adult?: boolean
  extra?: Record<string, unknown>
  putImages?: UploadedSlotImage[]
  removeSlots?: string[]
}

export function rowToMaterialCollection(row: typeof materialCollections.$inferSelect): MaterialCollection {
  const out: MaterialCollection = {
    id: row.id,
    name: row.name,
    refs: Array.isArray(row.refs) ? row.refs : [],
  }
  if (row.description) out.description = row.description
  if (row.palette) out.palette = row.palette
  if (row.prompt) out.prompt = row.prompt
  return out
}

export function parseMaterialTarget(
  rawRef: string,
  kindHint?: 'entry' | 'collection',
): { kind: 'entry' | 'collection'; packId: string; id: string; canonicalRef: string } | undefined {
  const clean = typeof rawRef === 'string' ? rawRef.trim() : ''
  if (!clean) return undefined
  if (clean.startsWith('collection:')) {
    const inner = parseRef(clean.slice('collection:'.length))
    if (!inner) return undefined
    return {
      kind: 'collection',
      packId: inner.packId,
      id: inner.id,
      canonicalRef: `${inner.packId}:${inner.id}`,
    }
  }
  const parsed = parseRef(clean)
  if (!parsed) return undefined
  return {
    kind: kindHint === 'collection' ? 'collection' : 'entry',
    packId: parsed.packId,
    id: parsed.id,
    canonicalRef: `${parsed.packId}:${parsed.id}`,
  }
}

function sanitizeSegment(raw: string): string {
  const ascii = raw.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32)
  const hash = crypto.createHash('sha1').update(raw).digest('hex').slice(0, 8)
  return ascii ? `${ascii}_${hash}` : hash
}

function pruneMaterializedDir(dir: string): void {
  try {
    const entries = fs.readdirSync(dir)
      .filter(name => !name.endsWith('.tmp'))
      .map(name => {
        const full = path.join(dir, name)
        const stat = fs.statSync(full)
        return { full, mtimeMs: stat.mtimeMs, size: stat.size }
      })
      .sort((a, b) => a.mtimeMs - b.mtimeMs)

    let totalBytes = entries.reduce((sum, e) => sum + e.size, 0)
    let remaining = entries.length
    for (const item of entries) {
      if (remaining <= MAX_MATERIALIZED_FILES && totalBytes <= MAX_MATERIALIZED_BYTES) break
      try {
        fs.unlinkSync(item.full)
        remaining -= 1
        totalBytes -= item.size
      } catch {
        // ignore concurrent unlink
      }
    }
  } catch {
    // ignore prune failures
  }
}

export function writeMaterializedUpload(
  uploadsDir: string,
  packId: string,
  entryId: string,
  slot: string,
  buffer: Buffer,
): { filePath: string; mediaType: string } {
  const { mediaType, ext } = validateImageBuffer(buffer)
  const targetDir = path.join(uploadsDir, 'materials')
  fs.mkdirSync(targetDir, { recursive: true })
  const fileName = `${sanitizeSegment(packId)}_${sanitizeSegment(entryId)}_${sanitizeSegment(slot)}.${ext}`
  const targetPath = resolveInside(targetDir, fileName)
  writeFileAtomic(targetPath, buffer)
  pruneMaterializedDir(targetDir)
  return { filePath: targetPath, mediaType }
}
