import fs from 'node:fs'
import path from 'node:path'
import { BadRequestException, NotFoundException } from '@nestjs/common'
import {
  buildPackManifest,
  formatRef,
  mediaTypeOf,
  PERSONAL_PACK_ID,
  PERSONAL_PACK_NAME,
  scoreMaterialMatch,
  UNTRUSTED_MATERIAL_NOTICE,
} from 'agent-comfyui-workbench-core/materials'
import type {
  MaterialCollection,
  MaterialEntry,
  MaterialHit,
  MaterialPackProvider,
  MaterialRegistry,
} from 'agent-comfyui-workbench-core/materials'
import type {
  MaterialCollectionHitDto,
  MaterialHitDto,
  MaterialInspectResult,
  MaterialRefPart,
} from '@atelier/shared'
import { parseMaterialTarget, resolveInside, writeMaterializedUpload } from './material-helpers.js'

function buildHaystack(entry: MaterialEntry): string {
  return [
    entry.id,
    entry.name,
    entry.en ?? '',
    entry.subtitle ?? '',
    entry.description ?? '',
    entry.prompt ?? '',
    entry.negativePrompt ?? '',
    ...entry.taxonomy,
    ...entry.tags,
  ].join(' ').toLowerCase()
}

export function createPgPersonalProvider(deps: {
  personalDir: string
  getEntries: () => readonly MaterialEntry[]
  getCollections: () => readonly MaterialCollection[]
}): MaterialPackProvider {
  const { personalDir, getEntries, getCollections } = deps
  const toHit = (entry: MaterialEntry): MaterialHit => ({
    ...entry,
    packId: PERSONAL_PACK_ID,
    packName: PERSONAL_PACK_NAME,
    ref: formatRef(PERSONAL_PACK_ID, entry.id),
  })

  return {
    id: PERSONAL_PACK_ID,
    manifest: () => buildPackManifest({
      schema: 'cwb-material-pack/v1',
      id: PERSONAL_PACK_ID,
      name: PERSONAL_PACK_NAME,
      version: '1',
      kind: 'local',
      writable: true,
      defaultRole: 'character',
      entries: [...getEntries()],
      collections: [...getCollections()],
    }),
    search: options => {
      const terms = (options.query ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean)
      const filtered: Array<{ entry: MaterialEntry; score: number }> = []
      for (const entry of getEntries()) {
        if (options.onlySafe && entry.adult) continue
        if (options.role && entry.role !== options.role) continue
        if (options.category && entry.taxonomy[0] !== options.category) continue
        if (options.subcategory && entry.taxonomy[1] !== options.subcategory) continue
        if (terms.length > 0) {
          const hay = buildHaystack(entry)
          if (!terms.every(t => hay.includes(t))) continue
          filtered.push({ entry, score: scoreMaterialMatch(entry, terms) })
        } else {
          filtered.push({ entry, score: 0 })
        }
      }
      if (terms.length > 0) filtered.sort((a, b) => b.score - a.score)
      const offset = Math.max(0, options.offset ?? 0)
      const limit = Math.min(100, Math.max(1, options.limit ?? 40))
      return {
        items: filtered.slice(offset, offset + limit).map(x => toHit(x.entry)),
        total: filtered.length,
      }
    },
    get: id => getEntries().find(e => e.id === id),
    collections: query => {
      const q = (query ?? '').trim().toLowerCase()
      const all = getCollections()
      if (!q) return [...all]
      return all.filter(c =>
        `${c.id} ${c.name} ${c.description ?? ''} ${c.prompt ?? ''}`.toLowerCase().includes(q),
      )
    },
    fetchImage: async (id, slot) => {
      const entry = getEntries().find(e => e.id === id)
      if (!entry) throw new NotFoundException(`找不到个人素材：${id}`)
      const media = (slot ? entry.media.find(m => m.slot === slot) : undefined) ?? entry.media[0]
      if (!media) throw new NotFoundException(`个人素材「${entry.name}」没有图片槽位`)
      const fullPath = resolveInside(personalDir, media.full)
      if (!fs.existsSync(fullPath)) throw new NotFoundException(`个人素材图片缺失：${media.full}`)
      const buffer = fs.readFileSync(fullPath)
      const mediaType = mediaTypeOf(buffer) ?? 'image/png'
      return { buffer, mediaType, from: 'local' }
    },
    materialize: async (id, slot, _size, uploadsDir) => {
      const entry = getEntries().find(e => e.id === id)
      if (!entry) throw new NotFoundException(`找不到个人素材：${id}`)
      const media = (slot ? entry.media.find(m => m.slot === slot) : undefined) ?? entry.media[0]
      if (!media) throw new NotFoundException(`个人素材「${entry.name}」没有图片`)
      const fullPath = resolveInside(personalDir, media.full)
      if (!fs.existsSync(fullPath)) throw new NotFoundException(`个人素材图片缺失：${media.full}`)
      const buf = fs.readFileSync(fullPath)
      const { filePath, mediaType } = writeMaterializedUpload(uploadsDir, PERSONAL_PACK_ID, entry.id, media.slot, buf)
      return { file: filePath, mediaType }
    },
  }
}

export function resolveMaterialRefsForChat(
  refs: ReadonlyArray<{ ref: string; kind?: 'entry' | 'collection'; slot?: string }>,
  deps: {
    getEntry: (ref: string) => MaterialHitDto
    getCollection: (ref: string) => MaterialCollectionHitDto
  },
): MaterialRefPart[] {
  const out: MaterialRefPart[] = []
  for (const item of refs) {
    const target = parseMaterialTarget(item.ref, item.kind)
    if (!target) throw new BadRequestException(`无效的素材引用：${item.ref}`)

    if (target.kind === 'collection') {
      const col = deps.getCollection(target.canonicalRef)
      const summary = (col.prompt || col.description || '').replace(/\s+/g, ' ').trim()
      out.push({
        type: 'material_ref',
        ref: col.ref,
        kind: 'collection',
        packId: col.packId,
        packName: col.packName,
        name: col.name,
        hasImage: false,
        ...(summary ? { promptSummary: summary.slice(0, 80) } : {}),
      })
      continue
    }

    const hit = deps.getEntry(target.canonicalRef)
    const chosen = (item.slot ? hit.media.find(m => m.slot === item.slot) : undefined) ?? hit.media[0]
    const summary = (hit.prompt || hit.en || hit.description || '').replace(/\s+/g, ' ').trim()
    out.push({
      type: 'material_ref',
      ref: hit.ref,
      kind: 'entry',
      packId: hit.packId,
      packName: hit.packName,
      name: hit.name,
      role: hit.role,
      ...(chosen ? { slot: chosen.slot, slotLabel: chosen.label } : {}),
      hasImage: Boolean(chosen),
      ...(chosen?.crop ? { crop: chosen.crop, imageFile: chosen.thumb } : {}),
      ...(summary ? { promptSummary: summary.slice(0, 80) } : {}),
    })
  }
  return out
}

export async function executeInspectMaterial(
  opts: {
    ref: string
    kind?: 'entry' | 'collection'
    slot?: string
    materialize?: boolean
    allowMaterialize?: boolean
  },
  deps: {
    registry: MaterialRegistry
    uploadsDir: string
    getEntry: (ref: string) => MaterialHitDto
    getCollection: (ref: string) => MaterialCollectionHitDto
  },
): Promise<MaterialInspectResult> {
  const target = parseMaterialTarget(opts.ref, opts.kind)
  if (!target) throw new BadRequestException(`无效的素材引用：${opts.ref}`)

  if (target.kind === 'collection') {
    const col = deps.getCollection(target.canonicalRef)
    const members = col.refs.map(memberRef => {
      const hit = deps.registry.getEntry(memberRef)
      return hit
        ? { ref: hit.ref, name: hit.name, role: hit.role, ...(hit.prompt ? { prompt: hit.prompt } : {}) }
        : { ref: memberRef, name: memberRef }
    })
    return {
      ok: true,
      kind: 'collection',
      ref: col.ref,
      packId: col.packId,
      packName: col.packName,
      name: col.name,
      ...(col.description ? { description: col.description } : {}),
      ...(col.palette ? { palette: col.palette } : {}),
      ...(col.prompt ? { prompt: col.prompt } : {}),
      members,
      untrustedNotice: UNTRUSTED_MATERIAL_NOTICE,
    }
  }

  const hit = deps.getEntry(target.canonicalRef)
  const chosen = (opts.slot ? hit.media.find(m => m.slot === opts.slot) : undefined) ?? hit.media[0]
  const designTip = typeof hit.extra?.designTip === 'string' ? hit.extra.designTip : undefined

  const base: MaterialInspectResult = {
    ok: true,
    kind: 'entry',
    ref: hit.ref,
    packId: hit.packId,
    packName: hit.packName,
    name: hit.name,
    role: hit.role,
    ...(hit.en ? { en: hit.en } : {}),
    ...(hit.subtitle ? { subtitle: hit.subtitle } : {}),
    ...(hit.description ? { description: hit.description } : {}),
    ...(designTip ? { designTip } : {}),
    taxonomy: hit.taxonomy,
    tags: hit.tags,
    ...(hit.prompt ? { prompt: hit.prompt } : {}),
    ...(hit.negativePrompt ? { negativePrompt: hit.negativePrompt } : {}),
    slots: hit.media.map(m => ({
      slot: m.slot,
      label: m.label,
      ...(m.crop ? { isSpriteSheet: true } : {}),
    })),
    untrustedNotice: UNTRUSTED_MATERIAL_NOTICE,
  }

  if (opts.materialize) {
    if (opts.allowMaterialize === false) {
      return { ...base, materialized: false, note: '当前只读回合不允许落盘素材图片' }
    }
    if (!chosen) {
      return { ...base, materialized: false, note: '该素材为纯提示词卡，没有关联图片' }
    }
    if (chosen.crop) {
      return {
        ...base,
        materialized: false,
        isSpriteSheet: true,
        note: '该素材为多格拼图板（未裁切），请直接使用 prompt / en 文本提示词，严禁将整板喂入图槽。',
      }
    }
    const fetched = await deps.registry.fetchImage(hit.ref, chosen.slot, 'full')
    const { filePath, mediaType } = writeMaterializedUpload(
      deps.uploadsDir,
      hit.packId,
      hit.id,
      chosen.slot,
      fetched.buffer,
    )
    return { ...base, materialized: true, localPath: filePath, mediaType }
  }

  return base
}

const MAX_GEMINI_INLINE_BYTES = 4 * 1024 * 1024

export function resolvePersonalEntryInlineImage(
  personalDir: string,
  entries: ReadonlyArray<MaterialEntry>,
  ref: string,
  slot?: string,
): { mimeType: string; data: string } | undefined {
  const target = parseMaterialTarget(ref, 'entry')
  if (!target || target.packId !== PERSONAL_PACK_ID) return undefined
  const entry = entries.find(e => e.id === target.id)
  if (!entry) return undefined
  const media = (slot ? entry.media.find(m => m.slot === slot) : undefined) ?? entry.media[0]
  if (!media || media.crop) return undefined
  try {
    const candidate = resolveInside(personalDir, media.full)
    const baseReal = fs.realpathSync.native(personalDir)
    const real = fs.realpathSync.native(candidate)
    if (real !== baseReal && !real.startsWith(`${baseReal}${path.sep}`)) return undefined
    const stat = fs.statSync(real)
    if (stat.size <= 0 || stat.size > MAX_GEMINI_INLINE_BYTES) return undefined
    const buf = fs.readFileSync(real)
    const mimeType = mediaTypeOf(buf)
    return mimeType ? { mimeType, data: buf.toString('base64') } : undefined
  } catch {
    return undefined
  }
}
