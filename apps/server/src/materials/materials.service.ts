import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BadRequestException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common'
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import { desc, eq } from 'drizzle-orm'
import { formatRef, PERSONAL_PACK_ID } from 'agent-comfyui-workbench-core/materials'
import type {
  MaterialCollection,
  MaterialEntry,
  MaterialImageResult,
  MaterialMedia,
  MaterialRole,
  MaterialSearchOptions,
} from 'agent-comfyui-workbench-core/materials'
import type {
  MaterialCollectionHitDto,
  MaterialHitDto,
  MaterialImportResult,
  MaterialInspectResult,
  MaterialPackManifestDto,
  MaterialRefPart,
  MaterialSearchResponse,
} from '@atelier/shared'
import { AssetsService } from '../assets/assets.service.js'
import { DRIZZLE } from '../database/database.module.js'
import type { AtelierDb } from '../database/database.module.js'
import { materialCollections, materialEntries } from '../database/schema.js'
import { WorkbenchService } from '../workbench/workbench.service.js'
import { exportPersonalZip, parseIncomingBundle, prepareImportPlan } from './material-bundle.js'
import {
  assertSafeId,
  assertSafeSlot,
  cleanStrings,
  generateSafeId,
  normalizeRole,
  parseMaterialTarget,
  resolveInside,
  rowToMaterialCollection,
  rowToMaterialEntry,
  validateImageBuffer,
} from './material-helpers.js'
import {
  createPgPersonalProvider,
  executeInspectMaterial,
  resolveMaterialRefsForChat,
  resolvePersonalEntryInlineImage,
} from './material-inspect.js'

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

function resolveDefaultMaterialsDir(): string {
  const envDir = process.env.ATELIER_MATERIALS_DIR?.trim()
  if (envDir) return path.resolve(envDir)
  const here = path.dirname(fileURLToPath(import.meta.url))
  return path.resolve(here, '..', '..', '..', '..', 'data', 'materials', 'personal')
}

@Injectable()
export class MaterialsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('MaterialsService')
  readonly personalDir: string
  private entriesCache: MaterialEntry[] = []
  private collectionsCache: MaterialCollection[] = []
  private unregisterProvider: (() => void) | undefined
  private readonly changeListeners = new Set<() => void>()

  constructor(
    @Inject(DRIZZLE) private readonly db: AtelierDb,
    @Inject(WorkbenchService) private readonly workbench: WorkbenchService,
    @Optional() @Inject(AssetsService) private readonly assets?: AssetsService,
  ) {
    this.personalDir = resolveDefaultMaterialsDir()
    fs.mkdirSync(this.personalDir, { recursive: true })
  }

  onChanged(listener: () => void): () => void {
    this.changeListeners.add(listener)
    return () => { this.changeListeners.delete(listener) }
  }

  async onModuleInit(): Promise<void> {
    await this.reloadCacheFromDb(false)
    const registry = this.workbench.runtime?.materialRegistry
    if (registry && typeof registry.register === 'function') {
      this.unregisterProvider = registry.register(createPgPersonalProvider({
        personalDir: this.personalDir,
        getEntries: () => this.entriesCache,
        getCollections: () => this.collectionsCache,
      }))
    }
    const driverMats = this.workbench.runtime?.driver?.materials as { personal?: () => undefined } | undefined
    if (driverMats && typeof driverMats.personal === 'function') {
      driverMats.personal = () => undefined
    }
  }

  onModuleDestroy(): void {
    this.unregisterProvider?.()
    this.unregisterProvider = undefined
  }

  async reloadCacheFromDb(notify = true): Promise<void> {
    const [entryRows, colRows] = await Promise.all([
      this.db.select().from(materialEntries).orderBy(desc(materialEntries.createdAt)),
      this.db.select().from(materialCollections).orderBy(desc(materialCollections.createdAt)),
    ])
    this.entriesCache = entryRows.map(rowToMaterialEntry)
    this.collectionsCache = colRows.map(rowToMaterialCollection)
    if (notify) {
      for (const fn of this.changeListeners) { try { fn() } catch { /* ignore */ } }
    }
  }

  private get registry() {
    return this.workbench.runtime.materialRegistry
  }

  listPacks(): MaterialPackManifestDto[] {
    return this.registry.listPacks() as unknown as MaterialPackManifestDto[]
  }

  search(opts: MaterialSearchOptions): MaterialSearchResponse {
    return this.registry.search(opts) as unknown as MaterialSearchResponse
  }

  getEntry(ref: string): MaterialHitDto {
    const hit = this.registry.getEntry(ref)
    if (!hit) throw new NotFoundException(`找不到素材：${ref}`)
    return hit as unknown as MaterialHitDto
  }

  getCollection(ref: string): MaterialCollectionHitDto {
    const target = parseMaterialTarget(ref, 'collection')
    if (!target) throw new BadRequestException(`无效的组合卡引用：${ref}`)
    const res = this.registry.listCollections({ pack: target.packId, limit: 1000, offset: 0 })
    const hit = res.items.find(c => c.id === target.id)
    if (!hit) throw new NotFoundException(`找不到组合卡：${target.canonicalRef}`)
    return hit as unknown as MaterialCollectionHitDto
  }

  listCollections(opts?: { pack?: string; query?: string; limit?: number; offset?: number }): {
    items: MaterialCollectionHitDto[]
    total: number
  } {
    return this.registry.listCollections(opts) as unknown as { items: MaterialCollectionHitDto[]; total: number }
  }

  async fetchImage(params: {
    ref?: string
    slot?: string
    size?: 'thumb' | 'full'
    pack?: string
    file?: string
  }): Promise<MaterialImageResult> {
    if (params.pack && params.file) {
      const provider = this.registry.getPack(params.pack)
      if (!provider?.fetchFile) throw new NotFoundException(`素材包 ${params.pack} 不支持按路径取图`)
      return provider.fetchFile(params.file)
    }
    if (!params.ref) throw new BadRequestException('缺少 ref 参数')
    return this.registry.fetchImage(params.ref, params.slot ?? '', params.size === 'full' ? 'full' : 'thumb')
  }

  private writeSlotFile(entryId: string, slot: string, buffer: Buffer): { relPath: string; fullPath: string } {
    const { ext } = validateImageBuffer(buffer)
    const dir = resolveInside(this.personalDir, `images/${entryId}`)
    fs.mkdirSync(dir, { recursive: true })
    for (const oldExt of ['png', 'jpg', 'jpeg', 'webp']) {
      if (oldExt === ext) continue
      const stale = path.join(dir, `${slot}.${oldExt}`)
      if (fs.existsSync(stale)) {
        try { fs.unlinkSync(stale) } catch { /* ignore */ }
      }
    }
    const relPath = `images/${entryId}/${slot}.${ext}`
    const fullPath = resolveInside(this.personalDir, relPath)
    fs.writeFileSync(fullPath, buffer)
    return { relPath, fullPath }
  }

  async createPersonalEntry(input: CreatePersonalEntryPayload): Promise<{ entry: MaterialHitDto; note?: string }> {
    const name = typeof input.name === 'string' ? input.name.trim() : ''
    if (!name) throw new BadRequestException('素材名称不能为空')

    const id = input.id?.trim() ? assertSafeId(input.id) : generateSafeId('mat')
    if (this.entriesCache.some(e => e.id === id)) {
      throw new BadRequestException(`已存在相同 ID 的个人素材：${id}`)
    }

    const role = normalizeRole(input.role, 'character')
    const taxonomy = cleanStrings(input.taxonomy, 2)
    const tags = cleanStrings(input.tags, 40)
    const media: MaterialMedia[] = []
    const writtenFiles: string[] = []
    let note: string | undefined

    try {
      for (const img of input.images ?? []) {
        const slot = assertSafeSlot(img.slot)
        const { relPath, fullPath } = this.writeSlotFile(id, slot, img.buffer)
        writtenFiles.push(fullPath)
        media.push({ slot, label: img.label.trim() || slot, thumb: relPath, full: relPath })
      }

      if (input.fromAssetId && this.assets) {
        const asset = await this.assets.getById(input.fromAssetId)
        if (asset.trashedAt !== null || !this.workbench.isAuthorizedPath(asset.filePath)) {
          throw new BadRequestException('关联资产不可用或未通过文件授权')
        }
        if (asset.kind === 'image' && fs.existsSync(asset.filePath)) {
          const buf = fs.readFileSync(asset.filePath)
          const slot = assertSafeSlot(input.fromAssetSlot?.trim() || 'default')
          const { relPath, fullPath } = this.writeSlotFile(id, slot, buf)
          writtenFiles.push(fullPath)
          media.push({ slot, label: input.fromAssetLabel?.trim() || '参考图', thumb: relPath, full: relPath })
        } else if (asset.kind !== 'image') {
          note = '非图片资产已仅保存提示词与参数标签'
        }
      }

      if (input.fromMaterialRef) {
        const src = this.registry.getEntry(input.fromMaterialRef)
        if (!src) throw new NotFoundException(`找不到源素材：${input.fromMaterialRef}`)
        const srcMedia = (input.fromMaterialSlot ? src.media.find(m => m.slot === input.fromMaterialSlot) : undefined) ?? src.media[0]
        if (srcMedia) {
          if (srcMedia.crop) {
            note = '图鉴拼图板词条已存为纯提示词素材（未拷贝整板拼图），可后续自行补充参考图'
          } else {
            const fetched = await this.registry.fetchImage(src.ref, srcMedia.slot, 'full')
            const slot = assertSafeSlot(srcMedia.slot.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 40) || 'default')
            const { relPath, fullPath } = this.writeSlotFile(id, slot, fetched.buffer)
            writtenFiles.push(fullPath)
            media.push({ slot, label: srcMedia.label || slot, thumb: relPath, full: relPath })
          }
        }
      }

      const now = new Date()
      const extra: Record<string, unknown> = {
        ...(input.extra ?? {}),
        ...(input.fromAssetId ? { sourceAssetId: input.fromAssetId } : {}),
        ...(input.fromMaterialRef ? { sourceRef: input.fromMaterialRef } : {}),
        updatedAt: now.toISOString(),
      }

      await this.db.insert(materialEntries).values({
        id, role, name,
        en: input.en?.trim() || null,
        subtitle: input.subtitle?.trim() || null,
        description: input.description?.trim() || null,
        taxonomy: taxonomy.length > 0 ? taxonomy : ['默认分类'],
        tags,
        prompt: input.prompt?.trim() || null,
        negativePrompt: input.negativePrompt?.trim() || null,
        adult: input.adult === true,
        media, extra,
        createdAt: now, updatedAt: now,
      })
    } catch (err) {
      for (const file of writtenFiles) { try { fs.unlinkSync(file) } catch { /* ignore */ } }
      throw err
    }

    await this.reloadCacheFromDb()
    return { entry: this.getEntry(formatRef(PERSONAL_PACK_ID, id)), ...(note ? { note } : {}) }
  }

  async updatePersonalEntry(id: string, patch: UpdatePersonalEntryPayload): Promise<MaterialHitDto> {
    const cleanId = assertSafeId(id)
    const [current] = await this.db.select().from(materialEntries).where(eq(materialEntries.id, cleanId))
    if (!current) throw new NotFoundException(`找不到个人素材：${cleanId}`)

    const nextName = patch.name !== undefined ? patch.name.trim() : current.name
    if (!nextName) throw new BadRequestException('素材名称不能为空')
    const nextRole = patch.role !== undefined ? normalizeRole(patch.role, current.role) : current.role

    let nextMedia: MaterialMedia[] = Array.isArray(current.media) ? [...current.media] : []
    const filesToRemoveAfterDb: string[] = []
    for (const removeSlot of patch.removeSlots ?? []) {
      const found = nextMedia.find(m => m.slot === removeSlot)
      if (found) {
        filesToRemoveAfterDb.push(resolveInside(this.personalDir, found.full))
        nextMedia = nextMedia.filter(m => m.slot !== removeSlot)
      }
    }

    const writtenFiles: string[] = []
    try {
      for (const img of patch.putImages ?? []) {
        const slot = assertSafeSlot(img.slot)
        const { relPath, fullPath } = this.writeSlotFile(cleanId, slot, img.buffer)
        writtenFiles.push(fullPath)
        const item: MaterialMedia = { slot, label: img.label.trim() || slot, thumb: relPath, full: relPath }
        const idx = nextMedia.findIndex(m => m.slot === slot)
        if (idx >= 0) nextMedia[idx] = item
        else nextMedia.push(item)
      }

      const now = new Date()
      const optStr = (next: string | undefined, prev: string | null): string | null =>
        next === undefined ? prev : (next.trim() || null)
      const nextTax = patch.taxonomy !== undefined
        ? (cleanStrings(patch.taxonomy, 2).length > 0 ? cleanStrings(patch.taxonomy, 2) : ['默认分类'])
        : current.taxonomy

      await this.db.update(materialEntries).set({
        role: nextRole, name: nextName,
        en: optStr(patch.en, current.en),
        subtitle: optStr(patch.subtitle, current.subtitle),
        description: optStr(patch.description, current.description),
        taxonomy: nextTax,
        tags: patch.tags !== undefined ? cleanStrings(patch.tags, 40) : current.tags,
        prompt: optStr(patch.prompt, current.prompt),
        negativePrompt: optStr(patch.negativePrompt, current.negativePrompt),
        adult: patch.adult !== undefined ? patch.adult : current.adult,
        media: nextMedia,
        extra: { ...(current.extra ?? {}), ...(patch.extra ?? {}), updatedAt: now.toISOString() },
        updatedAt: now,
      }).where(eq(materialEntries.id, cleanId))
    } catch (err) {
      for (const file of writtenFiles) { try { fs.unlinkSync(file) } catch { /* ignore */ } }
      throw err
    }

    for (const oldFile of filesToRemoveAfterDb) {
      if (!writtenFiles.includes(oldFile) && fs.existsSync(oldFile)) {
        try { fs.unlinkSync(oldFile) } catch { /* ignore */ }
      }
    }

    await this.reloadCacheFromDb()
    return this.getEntry(formatRef(PERSONAL_PACK_ID, cleanId))
  }

  async deletePersonalEntry(id: string): Promise<{ ok: true }> {
    const cleanId = assertSafeId(id)
    const deleted = await this.db.delete(materialEntries).where(eq(materialEntries.id, cleanId)).returning({ id: materialEntries.id })
    if (deleted.length === 0) throw new NotFoundException(`找不到个人素材：${cleanId}`)
    try { fs.rmSync(resolveInside(this.personalDir, `images/${cleanId}`), { recursive: true, force: true }) } catch { /* ignore */ }
    await this.reloadCacheFromDb()
    return { ok: true }
  }

  async upsertPersonalCollection(input: {
    id?: string; name: string; description?: string; palette?: string; refs?: string[]; prompt?: string
  }): Promise<MaterialCollectionHitDto> {
    const name = typeof input.name === 'string' ? input.name.trim() : ''
    if (!name) throw new BadRequestException('组合卡名称不能为空')
    const id = input.id?.trim() ? assertSafeId(input.id) : generateSafeId('col')
    const refs = cleanStrings(input.refs, 64)
    const now = new Date()

    await this.db.insert(materialCollections).values({
      id, name,
      description: input.description?.trim() || null,
      palette: input.palette?.trim() || null,
      refs,
      prompt: input.prompt?.trim() || null,
      createdAt: now, updatedAt: now,
    }).onConflictDoUpdate({
      target: materialCollections.id,
      set: {
        name,
        description: input.description?.trim() || null,
        palette: input.palette?.trim() || null,
        refs,
        prompt: input.prompt?.trim() || null,
        updatedAt: now,
      },
    })

    await this.reloadCacheFromDb()
    return this.getCollection(formatRef(PERSONAL_PACK_ID, id))
  }

  async deletePersonalCollection(id: string): Promise<{ ok: true }> {
    const cleanId = assertSafeId(id)
    const deleted = await this.db.delete(materialCollections).where(eq(materialCollections.id, cleanId)).returning({ id: materialCollections.id })
    if (deleted.length === 0) throw new NotFoundException(`找不到个人组合卡：${cleanId}`)
    await this.reloadCacheFromDb()
    return { ok: true }
  }

  exportPersonalZip(): Buffer {
    return exportPersonalZip(this.entriesCache, this.collectionsCache, this.personalDir)
  }

  async importPersonalBundle(buffer: Buffer, mode: 'merge' | 'rename' = 'merge'): Promise<MaterialImportResult> {
    const { pack, imageMap } = parseIncomingBundle(buffer)
    const plan = prepareImportPlan({
      incoming: pack, imageMap,
      existingEntryIds: new Set(this.entriesCache.map(e => e.id)),
      existingCollectionIds: new Set(this.collectionsCache.map(c => c.id)),
      mode,
    })

    const writtenFiles: string[] = []
    try {
      for (const item of plan.items) {
        for (const img of item.imagesToWrite) {
          const fullPath = resolveInside(this.personalDir, img.relPath)
          fs.mkdirSync(path.dirname(fullPath), { recursive: true })
          fs.writeFileSync(fullPath, img.buffer)
          writtenFiles.push(fullPath)
        }
        const e = item.entry
        await this.db.insert(materialEntries).values({
          id: e.id, role: e.role, name: e.name,
          en: e.en ?? null, subtitle: e.subtitle ?? null, description: e.description ?? null,
          taxonomy: e.taxonomy, tags: e.tags,
          prompt: e.prompt ?? null, negativePrompt: e.negativePrompt ?? null,
          adult: e.adult === true, media: e.media, extra: e.extra ?? {},
        }).onConflictDoNothing({ target: materialEntries.id })
      }
      for (const col of plan.collections) {
        await this.db.insert(materialCollections).values({
          id: col.id, name: col.name,
          description: col.description ?? null, palette: col.palette ?? null,
          refs: col.refs, prompt: col.prompt ?? null,
        }).onConflictDoNothing({ target: materialCollections.id })
      }
    } catch (err) {
      for (const file of writtenFiles) { try { fs.unlinkSync(file) } catch { /* ignore */ } }
      throw err
    }

    await this.reloadCacheFromDb()
    this.logger.log(`导入素材包完成：added=${plan.summary.added}, skipped=${plan.summary.skipped}, renamed=${plan.summary.renamed}, collections=${plan.summary.collectionsAdded}`)
    return plan.summary
  }

  hasPersonalEntry(id: string): boolean {
    return this.entriesCache.some(e => e.id === id)
  }

  resolveAuthorizedPersonalImage(ref: string, slot?: string): { mimeType: string; data: string } | undefined {
    return resolvePersonalEntryInlineImage(this.personalDir, this.entriesCache, ref, slot)
  }

  resolveRefsForChat(refs: ReadonlyArray<{ ref: string; kind?: 'entry' | 'collection'; slot?: string }>): MaterialRefPart[] {
    return resolveMaterialRefsForChat(refs, {
      getEntry: ref => this.getEntry(ref),
      getCollection: ref => this.getCollection(ref),
    })
  }

  inspectMaterial(opts: {
    ref: string; kind?: 'entry' | 'collection'; slot?: string; materialize?: boolean; allowMaterialize?: boolean
  }): Promise<MaterialInspectResult> {
    return executeInspectMaterial(opts, {
      registry: this.registry,
      uploadsDir: this.workbench.uploadsDir,
      getEntry: ref => this.getEntry(ref),
      getCollection: ref => this.getCollection(ref),
    })
  }
}
