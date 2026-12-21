import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import { inArray, sql } from 'drizzle-orm'
import type { RagSyncProgress, RagSyncRequest, RagSyncScope } from '@atelier/shared'
import { AssetsService } from '../assets/assets.service.js'
import { raceWithTimeout } from '../async-utils.js'
import { DB_META, DRIZZLE } from '../database/database.module.js'
import type { AtelierDb, DatabaseMeta } from '../database/database.module.js'
import { ragChunks } from '../database/schema.js'
import { BackgroundJobsService } from '../jobs/background-jobs.service.js'
import { MaterialsService } from '../materials/materials.service.js'
import { WorkflowsService } from '../workflows/workflows.service.js'
import { EmbeddingService } from './embedding/embedding.service.js'
import { formatPgVectorLiteral } from './embedding/embedding.types.js'
import { RagChunksBuilder } from './rag-chunks.builder.js'
import type { RagChunkInput } from './rag-chunks.builder.js'

const VECTOR_BATCH_SIZE = 16
const LEXICAL_UPSERT_BATCH_SIZE = 64
const SQL_IN_CHUNK_SIZE = 500
const DEBOUNCE_MS = 1500

function isAutoSyncEnabled(): boolean {
  const flag = process.env.ATELIER_RAG_AUTO_SYNC?.trim()
  if (flag === '1') return true
  if (flag === '0') return false
  if (process.env.NODE_ENV === 'test' || Boolean(process.env.NODE_TEST_CONTEXT)) {
    return false
  }
  return true
}

function yieldEventLoop(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve))
}

function chunkArray<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size))
  }
  return chunks
}

@Injectable()
export class RagIngestionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RagIngestionService.name)
  private destroyed = false
  private abortController: AbortController | null = null
  private inFlightPromise: Promise<RagSyncProgress> | null = null
  private debounceTimer: ReturnType<typeof setTimeout> | null = null
  private readonly unsubscribers: Array<() => void> = []

  private progress: RagSyncProgress = {
    running: false,
    phase: 'idle',
    processed: 0,
    total: 0,
    embedded: 0,
    failed: 0,
  }

  constructor(
    @Inject(DRIZZLE) private readonly db: AtelierDb,
    @Inject(DB_META) private readonly dbMeta: DatabaseMeta,
    @Inject(RagChunksBuilder) private readonly builder: RagChunksBuilder,
    @Inject(EmbeddingService) private readonly embedding: EmbeddingService,
    @Optional() @Inject(AssetsService) private readonly assetsService?: AssetsService,
    @Optional() @Inject(MaterialsService) private readonly materialsService?: MaterialsService,
    @Optional() @Inject(WorkflowsService) private readonly workflowsService?: WorkflowsService,
    @Optional() @Inject(BackgroundJobsService) private readonly jobs?: BackgroundJobsService,
  ) {}

  onModuleInit(): void {
    const schedulePersonal = () => this.schedulePersonalSync()

    if (this.assetsService) this.unsubscribers.push(this.assetsService.onChanged(schedulePersonal))
    if (this.materialsService) this.unsubscribers.push(this.materialsService.onChanged(schedulePersonal))
    if (this.workflowsService) this.unsubscribers.push(this.workflowsService.onChanged(schedulePersonal))

    if (this.jobs) {
      this.jobs.registerHandler('rag_sync', async ({ job, signal }) => {
        const onAbort = (): void => { this.cancel() }
        signal.addEventListener('abort', onAbort, { once: true })
        try {
          if (signal.aborted) throw new Error('rag_sync aborted')
          const payload = job.payload as { bootstrap?: boolean; scope?: RagSyncScope; vectorize?: boolean }
          const res = payload.bootstrap
            ? await this.bootstrapSync()
            : await this.startSync({
                scope: payload.scope ?? 'personal',
                vectorize: payload.vectorize ?? true,
              })
          if (signal.aborted) throw new Error('rag_sync aborted')
          if (res.lastError) throw new Error(res.lastError)
          return { processed: res.processed, embedded: res.embedded, failed: res.failed }
        } finally {
          signal.removeEventListener('abort', onAbort)
        }
      })
    }

    if (isAutoSyncEnabled()) {
      if (this.jobs) {
        void this.jobs.enqueue({
          kind: 'rag_sync',
          dedupeKey: 'rag_sync:bootstrap',
          payload: { bootstrap: true },
          priority: 5,
          maxAttempts: 3,
        }).catch(err => {
          this.logger.warn(`RAG 启动后台同步入队失败: ${err instanceof Error ? err.message : String(err)}`)
        })
      } else {
        setImmediate(() => {
          if (this.destroyed) return
          void this.bootstrapSync().catch(err => {
            this.logger.warn(`RAG 启动后台同步异常: ${err instanceof Error ? err.message : String(err)}`)
          })
        })
      }
    }
  }

  schedulePersonalSync(): void {
    if (this.destroyed || !isAutoSyncEnabled()) return
    if (this.jobs) {
      void this.jobs.enqueue({
        kind: 'rag_sync',
        dedupeKey: 'rag_sync:personal',
        payload: { scope: 'personal', vectorize: true },
        delayMs: DEBOUNCE_MS,
        maxAttempts: 3,
      }).catch(() => {})
      return
    }
    if (this.debounceTimer) clearTimeout(this.debounceTimer)
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      if (!this.destroyed) {
        void this.startSync({ scope: 'personal', vectorize: true }).catch(() => {})
      }
    }, DEBOUNCE_MS)
  }

  async onModuleDestroy(): Promise<void> {
    this.destroyed = true
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    for (const unsub of this.unsubscribers.splice(0)) {
      unsub()
    }
    // Signal BackgroundJobsService first so any running rag_sync job is released without attempt penalty
    this.jobs?.beginShutdown()
    this.cancel()
    if (this.inFlightPromise) {
      await raceWithTimeout(this.inFlightPromise.catch(() => {}), 2500)
    }
  }

  getSyncProgress(): RagSyncProgress {
    return { ...this.progress }
  }

  cancel(): RagSyncProgress {
    if (this.abortController && !this.abortController.signal.aborted) {
      this.abortController.abort()
      if (this.progress.running) {
        this.progress = { ...this.progress, phase: 'cancelling' }
      }
    }
    return this.getSyncProgress()
  }

  private trackInFlight(task: () => Promise<RagSyncProgress>): Promise<RagSyncProgress> {
    if (this.inFlightPromise) {
      return this.inFlightPromise
    }
    const promise = task()
    this.inFlightPromise = promise
    void promise.finally(() => {
      if (this.inFlightPromise === promise) {
        this.inFlightPromise = null
      }
    })
    return promise
  }

  /** 启动时两阶段非阻塞引导：全程纳入 inFlightPromise 单飞锁，防止与手动同步或 PGlite 关闭竞态。 */
  private bootstrapSync(): Promise<RagSyncProgress> {
    return this.trackInFlight(async () => {
      await this.executeSync({ scope: 'all', vectorize: false })
      if (this.destroyed) return this.getSyncProgress()
      return this.executeSync({ scope: 'personal', vectorize: true })
    })
  }

  startSync(req: RagSyncRequest = {}): Promise<RagSyncProgress> {
    return this.trackInFlight(() => this.executeSync(req))
  }

  runSync(req: RagSyncRequest = {}): Promise<RagSyncProgress> {
    return this.startSync(req)
  }

  private async executeSync(req: RagSyncRequest = {}): Promise<RagSyncProgress> {
    if (this.destroyed) return this.getSyncProgress()
    const scope: RagSyncScope = req.scope ?? 'personal'
    const vectorize = req.vectorize !== false
    const forceReembed = req.forceReembed === true

    const controller = new AbortController()
    this.abortController = controller
    const signal = controller.signal

    this.progress = {
      running: true,
      phase: 'lexical',
      scope,
      processed: 0,
      total: 0,
      embedded: 0,
      failed: 0,
      startedAt: new Date().toISOString(),
    }

    try {
      const desired = await this.collectChunksForScope(scope)
      if (signal.aborted || this.destroyed) return this.finishProgress()

      this.progress.total = desired.length
      await this.upsertLexicalChunks(scope, desired, signal)
      if (signal.aborted || this.destroyed) return this.finishProgress()

      if (vectorize && this.dbMeta.pgvector) {
        await this.vectorizeScope(scope, desired, forceReembed, signal)
      }
      return this.finishProgress()
    } catch (err) {
      if (!signal.aborted && !this.destroyed) {
        const msg = err instanceof Error ? err.message : String(err)
        this.progress.lastError = msg
        this.logger.warn(`RAG 同步失败 (${scope}): ${msg}`)
      }
      return this.finishProgress()
    } finally {
      if (this.abortController === controller) {
        this.abortController = null
      }
    }
  }

  private finishProgress(): RagSyncProgress {
    this.progress = {
      ...this.progress,
      running: false,
      phase: 'idle',
      finishedAt: new Date().toISOString(),
    }
    return this.getSyncProgress()
  }

  private async collectChunksForScope(scope: RagSyncScope): Promise<RagChunkInput[]> {
    const out: RagChunkInput[] = []
    if (scope === 'personal' || scope === 'all') {
      out.push(...this.builder.buildWorkflowChunks())
      out.push(...(await this.builder.buildPersonalMaterialChunks()))
      out.push(...(await this.builder.buildAssetRecipeChunks()))
    }
    if (scope === 'builtin' || scope === 'all') {
      out.push(...this.builder.buildBuiltinMaterialChunks())
    }
    return out
  }

  private async upsertLexicalChunks(
    scope: RagSyncScope,
    desired: RagChunkInput[],
    signal: AbortSignal,
  ): Promise<void> {
    const existingRows = await this.db
      .select({
        id: ragChunks.id,
        sourceType: ragChunks.sourceType,
        pack: ragChunks.pack,
        contentHash: ragChunks.contentHash,
      })
      .from(ragChunks)

    const inScopeExisting = existingRows.filter(row => this.belongsToScope(row.sourceType, row.pack, scope))
    const existingHashMap = new Map(inScopeExisting.map(r => [r.id, r.contentHash]))
    const desiredIds = new Set(desired.map(c => c.id))

    const toDelete = inScopeExisting.filter(r => !desiredIds.has(r.id)).map(r => r.id)
    for (const idBatch of chunkArray(toDelete, SQL_IN_CHUNK_SIZE)) {
      if (signal.aborted || this.destroyed) return
      await this.db.delete(ragChunks).where(inArray(ragChunks.id, idBatch))
    }

    const changed: Array<{ chunk: RagChunkInput; existed: boolean }> = []
    for (const chunk of desired) {
      const prevHash = existingHashMap.get(chunk.id)
      if (prevHash === chunk.contentHash) {
        this.progress.processed += 1
      } else {
        changed.push({ chunk, existed: prevHash !== undefined })
      }
    }

    for (const batch of chunkArray(changed, LEXICAL_UPSERT_BATCH_SIZE)) {
      if (signal.aborted || this.destroyed) break
      const now = new Date()
      await this.db
        .insert(ragChunks)
        .values(batch.map(({ chunk }) => ({
          id: chunk.id,
          sourceType: chunk.sourceType,
          sourceId: chunk.sourceId,
          pack: chunk.pack,
          title: chunk.title,
          content: chunk.content,
          searchText: chunk.searchText,
          metadata: chunk.metadata,
          contentHash: chunk.contentHash,
          embeddingModel: null,
          updatedAt: now,
        })))
        .onConflictDoUpdate({
          target: ragChunks.id,
          set: {
            pack: sql`excluded.pack`,
            title: sql`excluded.title`,
            content: sql`excluded.content`,
            searchText: sql`excluded.search_text`,
            metadata: sql`excluded.metadata`,
            contentHash: sql`excluded.content_hash`,
            embeddingModel: null,
            updatedAt: now,
          },
        })

      if (this.dbMeta.pgvector) {
        const updatedExistingIds = batch.filter(item => item.existed).map(item => item.chunk.id)
        if (updatedExistingIds.length > 0) {
          const idList = sql.join(updatedExistingIds.map(id => sql`${id}`), sql`, `)
          await this.db.execute(sql`UPDATE rag_chunks SET embedding = NULL WHERE id IN (${idList})`)
        }
      }
      this.progress.processed += batch.length
      await yieldEventLoop()
    }
  }

  private async vectorizeScope(
    scope: RagSyncScope,
    desired: RagChunkInput[],
    forceReembed: boolean,
    signal: AbortSignal,
  ): Promise<void> {
    const modelTag = await this.embedding.getCurrentModelTag()
    if (!modelTag) return

    const scopeIds = desired.map(c => c.id)
    if (scopeIds.length === 0) return

    const existingRows: Array<{
      id: string
      title: string
      content: string
      embeddingModel: string | null
    }> = []
    for (const idBatch of chunkArray(scopeIds, SQL_IN_CHUNK_SIZE)) {
      if (signal.aborted || this.destroyed) return
      const rows = await this.db
        .select({
          id: ragChunks.id,
          title: ragChunks.title,
          content: ragChunks.content,
          embeddingModel: ragChunks.embeddingModel,
        })
        .from(ragChunks)
        .where(inArray(ragChunks.id, idBatch))
      existingRows.push(...rows)
    }

    const pending = existingRows.filter(row => forceReembed || row.embeddingModel !== modelTag)
    if (pending.length === 0) return

    this.progress = {
      ...this.progress,
      phase: 'vectorizing',
      scope,
      processed: 0,
      total: pending.length,
      embedded: 0,
      failed: 0,
    }

    for (let i = 0; i < pending.length; i += VECTOR_BATCH_SIZE) {
      if (signal.aborted || this.destroyed) break
      // 写让位于读：若前台正在算查询向量，等待查询结束后再提交下一批 ONNX/远程推理
      await this.embedding.waitForQueryIdle(signal)
      if (signal.aborted || this.destroyed) break
      const batch = pending.slice(i, i + VECTOR_BATCH_SIZE)
      const texts = batch.map(r => `${r.title}\n${r.content}`.slice(0, 2000))
      try {
        const res = await this.embedding.embedDocuments(texts, signal)
        if (!res || signal.aborted || this.destroyed) break
        for (let j = 0; j < batch.length; j++) {
          if (signal.aborted || this.destroyed) break
          const row = batch[j]!
          const vec = res.vectors[j]
          if (!vec) continue
          const vecLit = formatPgVectorLiteral(vec)
          await this.db.execute(
            sql`UPDATE rag_chunks SET embedding = ${vecLit}::vector, embedding_model = ${res.modelTag} WHERE id = ${row.id}`,
          )
          this.progress.embedded += 1
          this.progress.processed += 1
        }
      } catch (err) {
        if (signal.aborted || this.destroyed) break
        this.progress.failed += batch.length
        this.progress.processed += batch.length
        this.progress.lastError = err instanceof Error ? err.message : String(err)
        this.logger.warn(`向量化批次失败 (${i}/${pending.length}): ${this.progress.lastError}`)
        break
      }
      await yieldEventLoop()
    }
  }

  private belongsToScope(sourceType: string, pack: string | null, scope: RagSyncScope): boolean {
    if (scope === 'all') return true
    const isBuiltin = (sourceType === 'material_entry' || sourceType === 'material_collection') && pack !== 'personal'
    return scope === 'builtin' ? isBuiltin : !isBuiltin
  }
}
