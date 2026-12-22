import fs from 'node:fs'
import { BadRequestException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common'
import type { OnModuleInit } from '@nestjs/common'
import { and, asc, desc, eq, ilike, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { ensureThumb, forgetMeta, sidecarPathOf, thumbPathFor } from 'agent-comfyui-workbench-core/assets'
import type {
  AssetAspectFilter,
  AssetInspectResult,
  AssetItemDto,
  AssetKind,
  AssetListResponse,
  GenerationLineageResponse,
  GenerationRunDto,
} from '@atelier/shared'
import { DRIZZLE } from '../database/database.module.js'
import type { AtelierDb } from '../database/database.module.js'
import { assets, generationRuns } from '../database/schema.js'
import { ConversationEventBus } from '../events/conversation-event-bus.service.js'
import { assertUuid } from '../http-security.js'
import { queryAssetLineage } from '../workbench/lineage-query.js'
import { RunSyncService } from '../workbench/run-sync.service.js'
import { WorkbenchService } from '../workbench/workbench.service.js'
import { setAssetsFavoriteMany } from './asset-batch-ops.js'
import { extractAssetMetadata, readSidecarExtras } from './asset-meta-extractor.js'
import { executeRerunFromAsset } from './asset-rerun.js'
import { exportAssetsToZip, MAX_ZIP_EXPORT_ASSETS } from './asset-zip-export.js'

export interface AssetQueryOptions {
  q?: string
  workflow?: string
  checkpoint?: string
  aspect?: AssetAspectFilter
  favorite?: boolean
  kind?: AssetKind
  offset?: number
  limit?: number
}

function toAssetDto(row: typeof assets.$inferSelect): AssetItemDto {
  return {
    id: row.id,
    filePath: row.filePath,
    fileName: row.fileName,
    kind: row.kind,
    mime: row.mime,
    bytes: row.bytes,
    width: row.width,
    height: row.height,
    promptId: row.promptId,
    conversationId: row.conversationId,
    workflowId: row.workflowId,
    checkpoint: row.checkpoint,
    positivePrompt: row.positivePrompt,
    negativePrompt: row.negativePrompt,
    seed: row.seed,
    vars: row.vars,
    favorite: row.favorite,
    trashedAt: row.trashedAt ? row.trashedAt.toISOString() : null,
    parentPromptId: row.parentPromptId ?? null,
    parentAssetId: row.parentAssetId ?? null,
    createdAt: row.createdAt.toISOString(),
  }
}

@Injectable()
export class AssetsService implements OnModuleInit {
  private readonly logger = new Logger('AssetsService')
  private readonly changeListeners = new Set<() => void>()

  constructor(
    @Inject(DRIZZLE) private readonly db: AtelierDb,
    @Inject(WorkbenchService) private readonly workbench: WorkbenchService,
    @Inject(RunSyncService) private readonly runSync: RunSyncService,
    @Optional() @Inject(ConversationEventBus) private readonly eventBus?: ConversationEventBus,
  ) {}

  onChanged(listener: () => void): () => void {
    this.changeListeners.add(listener)
    return () => { this.changeListeners.delete(listener) }
  }

  private emitChanged(): void {
    for (const listener of this.changeListeners) {
      try { listener() } catch { /* ignore listener errors */ }
    }
  }

  onModuleInit(): void {
    this.runSync.onRunDone(async row => {
      await this.ingestFromRun(row)
    })
  }

  async ingestFromRun(runRow: typeof generationRuns.$inferSelect): Promise<AssetItemDto[]> {
    if (runRow.state !== 'done' || !runRow.artifacts || runRow.artifacts.length === 0) return []
    const created: AssetItemDto[] = []

    for (const artifact of runRow.artifacts) {
      if (!artifact.path || artifact.path.trim() === '') continue
      const meta = extractAssetMetadata(artifact, {
        workflowId: runRow.workflowId,
        vars: runRow.vars ?? {},
      })

      const inserted = await this.db
        .insert(assets)
        .values({
          filePath: meta.filePath,
          fileName: meta.fileName,
          kind: meta.kind,
          mime: meta.mime,
          bytes: meta.bytes,
          width: meta.width,
          height: meta.height,
          promptId: runRow.promptId,
          conversationId: runRow.conversationId,
          workflowId: meta.workflowId,
          checkpoint: meta.checkpoint,
          positivePrompt: meta.positivePrompt,
          negativePrompt: meta.negativePrompt,
          seed: meta.seed,
          vars: meta.vars,
          favorite: runRow.starred,
          parentPromptId: runRow.parentPromptId ?? null,
          parentAssetId: runRow.parentAssetId ?? null,
        })
        .onConflictDoNothing({ target: assets.filePath })
        .returning()

      const row = inserted[0]
      if (row) {
        const dto = toAssetDto(row)
        created.push(dto)
        this.eventBus?.broadcast({
          type: 'asset_created',
          conversationId: row.conversationId,
          asset: dto,
        })
      }
    }

    if (created.length > 0) this.emitChanged()
    return created
  }

  async list(query: AssetQueryOptions = {}): Promise<AssetListResponse> {
    const conditions: SQL[] = [isNull(assets.trashedAt)]

    const q = query.q?.trim()
    if (q) {
      const pattern = `%${q}%`
      const searchCond = or(
        ilike(assets.positivePrompt, pattern),
        ilike(assets.fileName, pattern),
        ilike(assets.workflowId, pattern),
        ilike(assets.checkpoint, pattern),
      )
      if (searchCond) conditions.push(searchCond)
    }
    if (query.workflow?.trim()) {
      conditions.push(eq(assets.workflowId, query.workflow.trim()))
    }
    if (query.checkpoint?.trim()) {
      conditions.push(ilike(assets.checkpoint, `%${query.checkpoint.trim()}%`))
    }
    if (query.favorite) {
      conditions.push(eq(assets.favorite, true))
    }
    if (query.kind === 'image' || query.kind === 'video' || query.kind === 'audio') {
      conditions.push(eq(assets.kind, query.kind))
    }
    if (query.aspect === 'landscape') {
      conditions.push(sql`${assets.width} IS NOT NULL AND ${assets.height} IS NOT NULL AND ${assets.width} > ${assets.height}`)
    } else if (query.aspect === 'portrait') {
      conditions.push(sql`${assets.width} IS NOT NULL AND ${assets.height} IS NOT NULL AND ${assets.height} > ${assets.width}`)
    } else if (query.aspect === 'square') {
      conditions.push(sql`${assets.width} IS NOT NULL AND ${assets.height} IS NOT NULL AND ${assets.width} = ${assets.height}`)
    }

    const whereClause = and(...conditions)
    const offset = Math.max(0, query.offset ?? 0)
    const limit = Math.min(120, Math.max(1, query.limit ?? 40))

    const [rows, countRows, workflowRows, checkpointRows] = await Promise.all([
      this.db
        .select()
        .from(assets)
        .where(whereClause)
        .orderBy(desc(assets.createdAt))
        .offset(offset)
        .limit(limit),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(assets)
        .where(whereClause),
      this.db
        .selectDistinct({ value: assets.workflowId })
        .from(assets)
        .where(and(isNull(assets.trashedAt), sql`${assets.workflowId} <> ''`)),
      this.db
        .selectDistinct({ value: assets.checkpoint })
        .from(assets)
        .where(and(isNull(assets.trashedAt), sql`${assets.checkpoint} <> ''`)),
    ])

    const total = Number(countRows[0]?.count ?? 0)
    return {
      items: rows.map(toAssetDto),
      total,
      hasMore: offset + rows.length < total,
      workflows: workflowRows.map(r => r.value).sort(),
      checkpoints: checkpointRows.map(r => r.value).sort(),
    }
  }

  async listTrash(offset = 0, limit = 60): Promise<{ items: AssetItemDto[]; total: number }> {
    const safeOffset = Math.max(0, offset)
    const safeLimit = Math.min(120, Math.max(1, limit))
    const [rows, countRows] = await Promise.all([
      this.db
        .select()
        .from(assets)
        .where(isNotNull(assets.trashedAt))
        .orderBy(desc(assets.trashedAt))
        .offset(safeOffset)
        .limit(safeLimit),
      this.db
        .select({ count: sql<number>`count(*)::int` })
        .from(assets)
        .where(isNotNull(assets.trashedAt)),
    ])
    return {
      items: rows.map(toAssetDto),
      total: Number(countRows[0]?.count ?? 0),
    }
  }

  async listByPromptId(promptId: string): Promise<AssetItemDto[]> {
    const rows = await this.db
      .select()
      .from(assets)
      .where(and(eq(assets.promptId, promptId), isNull(assets.trashedAt)))
      .orderBy(asc(assets.createdAt), asc(assets.fileName))
    return rows.map(toAssetDto)
  }

  async listAllByPromptId(promptId: string): Promise<AssetItemDto[]> {
    const rows = await this.db
      .select()
      .from(assets)
      .where(eq(assets.promptId, promptId))
      .orderBy(asc(assets.createdAt), asc(assets.fileName))
    return rows.map(toAssetDto)
  }

  async getById(id: string): Promise<AssetItemDto> {
    const cleanId = assertUuid(id)
    const [row] = await this.db.select().from(assets).where(eq(assets.id, cleanId))
    if (!row) throw new NotFoundException(`找不到资产：${cleanId}`)
    return toAssetDto(row)
  }

  async resolveActiveByIds(ids: string[]): Promise<AssetItemDto[]> {
    if (ids.length === 0) return []
    const cleanIds = ids.map(id => assertUuid(id, 'assetId'))
    const rows = await this.db
      .select()
      .from(assets)
      .where(and(inArray(assets.id, cleanIds), isNull(assets.trashedAt)))
    const byId = new Map(rows.map(r => [r.id, toAssetDto(r)]))
    const ordered: AssetItemDto[] = []
    for (const id of cleanIds) {
      const item = byId.get(id)
      if (!item || !this.workbench.isAuthorizedPath(item.filePath)) {
        throw new BadRequestException(`引用的资产无效、已移入回收站或未通过文件授权：${id}`)
      }
      ordered.push(item)
    }
    return ordered
  }

  async inspectAsset(id: string): Promise<AssetInspectResult> {
    const item = await this.getById(id)
    if (item.trashedAt !== null || !this.workbench.isAuthorizedPath(item.filePath)) {
      throw new NotFoundException(`资产不可用或已被移入回收站：${id}`)
    }
    const extras = readSidecarExtras(item.filePath)
    return {
      ok: true,
      assetId: item.id,
      filePath: item.filePath,
      fileName: item.fileName,
      kind: item.kind,
      mime: item.mime,
      width: item.width,
      height: item.height,
      workflowId: item.workflowId,
      checkpoint: item.checkpoint,
      seed: item.seed,
      positivePrompt: item.positivePrompt,
      negativePrompt: item.negativePrompt,
      vars: item.vars,
      favorite: item.favorite,
      promptId: item.promptId,
      ...(extras.loras ? { loras: extras.loras } : {}),
      hasWorkflowJson: extras.hasWorkflowJson,
    }
  }

  async getWorkflowJson(id: string): Promise<{ fileName: string; workflow: unknown }> {
    const item = await this.getById(id)
    if (!this.workbench.isAuthorizedPath(item.filePath)) {
      throw new ForbiddenException('该资产路径未通过授权校验')
    }
    const extras = readSidecarExtras(item.filePath)
    if (!extras.hasWorkflowJson) {
      throw new NotFoundException('该资产没有可导出的工作流 JSON（缺少 Sidecar）')
    }
    return { fileName: item.fileName, workflow: extras.workflowJson }
  }

  async resolveThumbFile(id: string): Promise<{ filePath: string; mime: string }> {
    const item = await this.getById(id)
    if (!this.workbench.isAuthorizedPath(item.filePath)) {
      throw new ForbiddenException('该资产路径未通过授权校验')
    }
    if (item.kind !== 'image') {
      return { filePath: item.filePath, mime: item.mime }
    }
    try {
      const stat = fs.statSync(item.filePath)
      const thumbPath = await ensureThumb(item.filePath, stat)
      if (thumbPath && fs.existsSync(thumbPath)) {
        return { filePath: thumbPath, mime: 'image/webp' }
      }
    } catch {
      // Fallback to original image when sharp is unavailable or thumb fails.
    }
    return { filePath: item.filePath, mime: item.mime }
  }

  async setFavorite(id: string, favorite?: boolean): Promise<AssetItemDto> {
    const cleanId = assertUuid(id)
    const [existing] = await this.db.select().from(assets).where(eq(assets.id, cleanId))
    if (!existing) throw new NotFoundException(`找不到资产：${cleanId}`)
    const nextFav = typeof favorite === 'boolean' ? favorite : !existing.favorite
    const [updated] = await this.db
      .update(assets)
      .set({ favorite: nextFav })
      .where(eq(assets.id, cleanId))
      .returning()

    if (existing.promptId) {
      if (nextFav) {
        await this.db
          .update(generationRuns)
          .set({ starred: true })
          .where(eq(generationRuns.promptId, existing.promptId))
      } else {
        const remaining = await this.db
          .select({ count: sql<number>`count(*)::int` })
          .from(assets)
          .where(and(
            eq(assets.promptId, existing.promptId),
            isNull(assets.trashedAt),
            eq(assets.favorite, true),
          ))
        if (Number(remaining[0]?.count ?? 0) === 0) {
          await this.db
            .update(generationRuns)
            .set({ starred: false })
            .where(eq(generationRuns.promptId, existing.promptId))
        }
      }
    }
    this.emitChanged()
    return toAssetDto(updated!)
  }

  async syncFavoriteFromRun(promptId: string, starred: boolean): Promise<void> {
    const updated = await this.db
      .update(assets)
      .set({ favorite: starred })
      .where(and(eq(assets.promptId, promptId), isNull(assets.trashedAt)))
      .returning({ id: assets.id })
    if (updated.length > 0) this.emitChanged()
  }

  async setFavoriteMany(ids: string[], favorite: boolean): Promise<{ updated: number; favorite: boolean }> {
    const res = await setAssetsFavoriteMany(this.db, ids, favorite)
    if (res.updated > 0) this.emitChanged()
    return res
  }

  async exportZip(ids: string[], stripMetadata: boolean) {
    const uniqueIds = [...new Set(ids)].map(id => assertUuid(id, 'ids'))
    if (uniqueIds.length === 0) throw new BadRequestException('请至少选择一个资产')
    if (uniqueIds.length > MAX_ZIP_EXPORT_ASSETS) throw new BadRequestException(`单次最多打包下载 ${MAX_ZIP_EXPORT_ASSETS} 个资产`)
    const rows = await this.db.select().from(assets).where(and(inArray(assets.id, uniqueIds), isNull(assets.trashedAt)))
    const byId = new Map(rows.map(r => [r.id, toAssetDto(r)]))
    const ordered = uniqueIds.map(id => byId.get(id)).filter((x): x is AssetItemDto => Boolean(x))
    return exportAssetsToZip({ assets: ordered, stripMetadata, isAuthorizedPath: p => this.workbench.isAuthorizedPath(p) })
  }

  async trashMany(ids: string[]): Promise<{ trashed: number }> {
    if (ids.length === 0) return { trashed: 0 }
    const cleanIds = ids.map(id => assertUuid(id, 'ids'))
    const updated = await this.db
      .update(assets)
      .set({ trashedAt: new Date() })
      .where(and(inArray(assets.id, cleanIds), isNull(assets.trashedAt)))
      .returning({ id: assets.id })
    if (updated.length > 0) this.emitChanged()
    return { trashed: updated.length }
  }

  async restore(id: string): Promise<AssetItemDto> {
    const cleanId = assertUuid(id)
    const [updated] = await this.db
      .update(assets)
      .set({ trashedAt: null })
      .where(eq(assets.id, cleanId))
      .returning()
    if (!updated) throw new NotFoundException(`找不到资产：${cleanId}`)
    this.emitChanged()
    return toAssetDto(updated)
  }

  private removePhysicalFiles(filePath: string): void {
    let thumbPath: string | undefined
    const exists = fs.existsSync(filePath)
    if (exists) {
      if (!this.workbench.isAuthorizedPath(filePath)) {
        throw new ForbiddenException('拒绝删除未授权目录内的文件')
      }
      try {
        const stat = fs.statSync(filePath)
        thumbPath = thumbPathFor(filePath, stat)
      } catch {
        // ignore stat errors
      }
      try {
        fs.unlinkSync(filePath)
      } catch (err) {
        this.logger.warn(`删除资产原文件失败 (${filePath}): ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    const sidecar = sidecarPathOf(filePath)
    if (fs.existsSync(sidecar) && this.workbench.isAuthorizedPath(sidecar)) {
      try { fs.unlinkSync(sidecar) } catch { /* ignore */ }
    }
    if (thumbPath && fs.existsSync(thumbPath)) {
      try { fs.unlinkSync(thumbPath) } catch { /* ignore */ }
    }
    forgetMeta(filePath)
  }

  async deletePermanent(id: string): Promise<{ ok: true }> {
    const cleanId = assertUuid(id)
    const [row] = await this.db.select().from(assets).where(eq(assets.id, cleanId))
    if (!row) throw new NotFoundException(`找不到资产：${cleanId}`)
    if (!row.trashedAt) {
      throw new BadRequestException('仅允许永久删除已移入回收站的资产')
    }
    this.removePhysicalFiles(row.filePath)
    await this.db.delete(assets).where(eq(assets.id, cleanId))
    this.emitChanged()
    return { ok: true }
  }

  async emptyTrash(): Promise<{ deleted: number }> {
    const rows = await this.db.select().from(assets).where(isNotNull(assets.trashedAt))
    for (const row of rows) {
      this.removePhysicalFiles(row.filePath)
    }
    if (rows.length > 0) {
      await this.db.delete(assets).where(isNotNull(assets.trashedAt))
      this.emitChanged()
    }
    return { deleted: rows.length }
  }

  async getLineage(id: string): Promise<GenerationLineageResponse> {
    const lineage = await queryAssetLineage(this.db, assertUuid(id, 'assetId'), {
      isAuthorizedPath: p => this.workbench.isAuthorizedPath(p),
    })
    if (!lineage.current) throw new NotFoundException(`找不到资产：${id}`)
    return lineage
  }

  async rerunFromAsset(id: string, opts?: { conversationId?: string }): Promise<{ run: GenerationRunDto; conversationId: string; createdConversation: boolean }> {
    const item = await this.getById(id)
    return executeRerunFromAsset({
      db: this.db, workbench: this.workbench, runSync: this.runSync,
      ...(this.eventBus ? { eventBus: this.eventBus } : {}), assertUuid,
    }, item, opts)
  }
}
