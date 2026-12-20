import fs from 'node:fs'
import { BadRequestException } from '@nestjs/common'
import {
  buildZip,
  PERSONAL_PACK_ID,
  PERSONAL_PACK_NAME,
  readZip,
} from 'agent-comfyui-workbench-core/materials'
import type {
  MaterialCollection,
  MaterialEntry,
  MaterialMedia,
  MaterialPackFile,
  ZipEntry,
} from 'agent-comfyui-workbench-core/materials'
import type { MaterialImportResult } from '@atelier/shared'
import {
  cleanStrings,
  generateSafeId,
  normalizeRole,
  resolveInside,
  SAFE_ID_RE,
  SAFE_SLOT_RE,
  validateImageBuffer,
} from './material-helpers.js'

export function exportPersonalZip(
  entries: readonly MaterialEntry[],
  collections: readonly MaterialCollection[],
  personalDir: string,
): Buffer {
  const pack: MaterialPackFile = {
    schema: 'cwb-material-pack/v1',
    id: PERSONAL_PACK_ID,
    name: PERSONAL_PACK_NAME,
    version: '1',
    kind: 'local',
    writable: true,
    defaultRole: 'character',
    entries: [...entries],
    collections: [...collections],
  }

  const files: ZipEntry[] = [
    { name: 'pack.json', data: Buffer.from(`${JSON.stringify(pack, null, 2)}\n`, 'utf8') },
  ]
  const seen = new Set<string>()
  for (const entry of entries) {
    for (const media of entry.media) {
      const rel = media.full.replace(/\\/g, '/')
      if (!rel || seen.has(rel)) continue
      seen.add(rel)
      try {
        const fullPath = resolveInside(personalDir, rel)
        if (fs.existsSync(fullPath)) {
          files.push({ name: rel, data: fs.readFileSync(fullPath) })
        }
      } catch {
        // Missing single image should not abort the entire export.
      }
    }
  }
  return buildZip(files)
}

export function parseIncomingBundle(buffer: Buffer): {
  pack: MaterialPackFile
  imageMap: Map<string, Buffer>
} {
  const imageMap = new Map<string, Buffer>()
  let raw: unknown

  const isZip = buffer.length >= 2 && buffer[0] === 0x50 && buffer[1] === 0x4b
  if (isZip) {
    const zipEntries = readZip(buffer)
    const rootManifest = zipEntries.find(e => e.name === 'pack.json')
    const nestedManifest = rootManifest ?? zipEntries.find(e => e.name.endsWith('/pack.json'))
    if (!nestedManifest) {
      throw new BadRequestException('ZIP 素材包中找不到 pack.json')
    }
    const prefix = nestedManifest.name === 'pack.json'
      ? ''
      : nestedManifest.name.slice(0, -'pack.json'.length)
    try {
      raw = JSON.parse(nestedManifest.data.toString('utf8'))
    } catch {
      throw new BadRequestException('pack.json 不是合法的 JSON')
    }
    for (const file of zipEntries) {
      if (file === nestedManifest) continue
      const rel = prefix && file.name.startsWith(prefix) ? file.name.slice(prefix.length) : file.name
      imageMap.set(rel.replace(/\\/g, '/'), file.data)
    }
  } else {
    try {
      raw = JSON.parse(buffer.toString('utf8'))
    } catch {
      throw new BadRequestException('上传的文件不是合法的 ZIP 或 JSON 素材包')
    }
  }

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new BadRequestException('pack.json 根节点必须是对象')
  }
  const obj = raw as Record<string, unknown>
  if (obj.schema !== 'cwb-material-pack/v1' || !Array.isArray(obj.entries)) {
    throw new BadRequestException('不支持的素材包格式：需要 schema = "cwb-material-pack/v1" 且包含 entries 数组')
  }

  return { pack: obj as unknown as MaterialPackFile, imageMap }
}

export interface PreparedImportItem {
  entry: MaterialEntry
  imagesToWrite: Array<{ relPath: string; buffer: Buffer }>
}

export interface PreparedImportPlan {
  items: PreparedImportItem[]
  collections: MaterialCollection[]
  summary: MaterialImportResult
}

export function prepareImportPlan(opts: {
  incoming: MaterialPackFile
  imageMap: Map<string, Buffer>
  existingEntryIds: ReadonlySet<string>
  existingCollectionIds: ReadonlySet<string>
  mode: 'merge' | 'rename'
}): PreparedImportPlan {
  const { incoming, imageMap, existingEntryIds, existingCollectionIds, mode } = opts
  const incomingPackId = typeof incoming.id === 'string' && incoming.id.trim() !== ''
    ? incoming.id.trim()
    : PERSONAL_PACK_ID

  const occupiedEntryIds = new Set(existingEntryIds)
  const occupiedColIds = new Set(existingCollectionIds)
  const idMap = new Map<string, string>()

  const items: PreparedImportItem[] = []
  let added = 0
  let skipped = 0
  let renamed = 0

  for (const rawEntry of incoming.entries) {
    if (!rawEntry || typeof rawEntry !== 'object') continue
    const name = typeof rawEntry.name === 'string' ? rawEntry.name.trim() : ''
    if (!name) continue

    const origId = typeof rawEntry.id === 'string' && SAFE_ID_RE.test(rawEntry.id.trim())
      ? rawEntry.id.trim()
      : generateSafeId('mat')

    let finalId = origId
    if (occupiedEntryIds.has(origId)) {
      if (mode === 'merge') {
        idMap.set(origId, origId)
        skipped += 1
        continue
      }
      finalId = generateSafeId('mat')
      while (occupiedEntryIds.has(finalId)) finalId = generateSafeId('mat')
      renamed += 1
    }
    occupiedEntryIds.add(finalId)
    idMap.set(origId, finalId)

    const mediaOut: MaterialMedia[] = []
    const imagesToWrite: Array<{ relPath: string; buffer: Buffer }> = []
    const rawMedia = Array.isArray(rawEntry.media) ? rawEntry.media : []
    for (let i = 0; i < rawMedia.length; i += 1) {
      const m = rawMedia[i]
      if (!m || typeof m !== 'object') continue
      const fullKey = typeof m.full === 'string' ? m.full.replace(/\\/g, '/') : ''
      const thumbKey = typeof m.thumb === 'string' ? m.thumb.replace(/\\/g, '/') : ''
      const buf = (fullKey ? imageMap.get(fullKey) : undefined) ?? (thumbKey ? imageMap.get(thumbKey) : undefined)
      if (!buf) continue
      let ext: string
      try {
        ext = validateImageBuffer(buf).ext
      } catch {
        continue
      }
      const rawSlot = typeof m.slot === 'string' ? m.slot.trim() : ''
      const slot = SAFE_SLOT_RE.test(rawSlot) ? rawSlot : `img_${i + 1}`
      const relPath = `images/${finalId}/${slot}.${ext}`
      imagesToWrite.push({ relPath, buffer: buf })
      mediaOut.push({
        slot,
        label: typeof m.label === 'string' && m.label.trim() !== '' ? m.label.trim() : slot,
        thumb: relPath,
        full: relPath,
        ...(typeof m.aspect === 'number' && Number.isFinite(m.aspect) ? { aspect: m.aspect } : {}),
      })
    }

    const taxonomy = cleanStrings(rawEntry.taxonomy, 2)
    const entry: MaterialEntry = {
      id: finalId,
      role: normalizeRole(rawEntry.role, 'other'),
      name,
      taxonomy: taxonomy.length > 0 ? taxonomy : ['导入素材'],
      tags: cleanStrings(rawEntry.tags, 40),
      media: mediaOut,
      extra: {
        ...(rawEntry.extra && typeof rawEntry.extra === 'object' ? rawEntry.extra : {}),
        updatedAt: new Date().toISOString(),
      },
    }
    if (typeof rawEntry.en === 'string' && rawEntry.en.trim()) entry.en = rawEntry.en.trim()
    if (typeof rawEntry.subtitle === 'string' && rawEntry.subtitle.trim()) entry.subtitle = rawEntry.subtitle.trim()
    if (typeof rawEntry.description === 'string' && rawEntry.description.trim()) entry.description = rawEntry.description.trim()
    if (typeof rawEntry.prompt === 'string' && rawEntry.prompt.trim()) entry.prompt = rawEntry.prompt.trim()
    if (typeof rawEntry.negativePrompt === 'string' && rawEntry.negativePrompt.trim()) entry.negativePrompt = rawEntry.negativePrompt.trim()
    if (rawEntry.adult === true) entry.adult = true

    items.push({ entry, imagesToWrite })
    added += 1
  }

  const collections: MaterialCollection[] = []
  let collectionsAdded = 0
  const rawCols = Array.isArray(incoming.collections) ? incoming.collections : []
  for (const rawCol of rawCols) {
    if (!rawCol || typeof rawCol !== 'object') continue
    const name = typeof rawCol.name === 'string' ? rawCol.name.trim() : ''
    if (!name) continue

    const origId = typeof rawCol.id === 'string' && SAFE_ID_RE.test(rawCol.id.trim())
      ? rawCol.id.trim()
      : generateSafeId('col')
    let finalId = origId
    if (occupiedColIds.has(origId)) {
      if (mode === 'merge') continue
      finalId = generateSafeId('col')
      while (occupiedColIds.has(finalId)) finalId = generateSafeId('col')
    }
    occupiedColIds.add(finalId)

    const rawRefs = cleanStrings(rawCol.refs, 64)
    const rewrittenRefs = rawRefs.map(ref => {
      const colonIdx = ref.indexOf(':')
      if (colonIdx <= 0) return ref
      const prefix = ref.slice(0, colonIdx)
      const memberId = ref.slice(colonIdx + 1)
      if (prefix === incomingPackId || prefix === PERSONAL_PACK_ID) {
        const mapped = idMap.get(memberId)
        if (mapped) return `${PERSONAL_PACK_ID}:${mapped}`
      }
      return ref
    })

    const col: MaterialCollection = {
      id: finalId,
      name,
      refs: rewrittenRefs,
    }
    if (typeof rawCol.description === 'string' && rawCol.description.trim()) col.description = rawCol.description.trim()
    if (typeof rawCol.palette === 'string' && rawCol.palette.trim()) col.palette = rawCol.palette.trim()
    if (typeof rawCol.prompt === 'string' && rawCol.prompt.trim()) col.prompt = rawCol.prompt.trim()
    collections.push(col)
    collectionsAdded += 1
  }

  return {
    items,
    collections,
    summary: { added, skipped, renamed, collectionsAdded },
  }
}
