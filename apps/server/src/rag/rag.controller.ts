import { BadRequestException, Body, Controller, Get, Inject, Post, Query } from '@nestjs/common'
import { sql } from 'drizzle-orm'
import type {
  RagSearchMode,
  RagSearchRequest,
  RagSearchResponse,
  RagSourceStats,
  RagSourceType,
  RagStatusResponse,
  RagSyncProgress,
  RagSyncRequest,
} from '@atelier/shared'
import { DB_META, DRIZZLE } from '../database/database.module.js'
import type { AtelierDb, DatabaseMeta } from '../database/database.module.js'
import { EmbeddingService } from './embedding/embedding.service.js'
import { RagIngestionService } from './rag-ingestion.service.js'
import { RagSearchService } from './rag-search.service.js'

const ALL_SOURCES: RagSourceType[] = [
  'workflow',
  'material_entry',
  'material_collection',
  'asset_recipe',
]
const VALID_SOURCE_SET = new Set<string>(ALL_SOURCES)
const VALID_MODE_SET = new Set<string>(['hybrid', 'vector', 'lexical'])

interface SourceCountRow {
  source_type: RagSourceType
  total: number | string
  vectorized: number | string
  current_model_vectorized: number | string
}

function extractRows<T>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[]
  if (res && typeof res === 'object' && 'rows' in res && Array.isArray((res as { rows: unknown }).rows)) {
    return (res as { rows: T[] }).rows
  }
  return []
}

@Controller('api/rag')
export class RagController {
  constructor(
    @Inject(DRIZZLE) private readonly db: AtelierDb,
    @Inject(DB_META) private readonly dbMeta: DatabaseMeta,
    @Inject(EmbeddingService) private readonly embedding: EmbeddingService,
    @Inject(RagIngestionService) private readonly ingestion: RagIngestionService,
    @Inject(RagSearchService) private readonly searchService: RagSearchService,
  ) {}

  @Get('status')
  async status(): Promise<RagStatusResponse> {
    const embStatus = await this.embedding.getStatus()
    const tag = embStatus.modelTag ?? ''
    const raw = await this.db.execute(sql`
      SELECT
        source_type,
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE embedding_model IS NOT NULL)::int AS vectorized,
        COUNT(*) FILTER (WHERE embedding_model = ${tag} AND ${tag} <> '')::int AS current_model_vectorized
      FROM rag_chunks
      GROUP BY source_type
    `)

    const rows = extractRows<SourceCountRow>(raw)
    const rowMap = new Map(rows.map(r => [r.source_type, r]))
    const bySource: RagSourceStats[] = ALL_SOURCES.map(src => {
      const r = rowMap.get(src)
      return {
        sourceType: src,
        total: Number(r?.total ?? 0),
        vectorized: Number(r?.vectorized ?? 0),
        currentModelVectorized: Number(r?.current_model_vectorized ?? 0),
      }
    })

    const totals = bySource.reduce(
      (acc, cur) => ({
        chunks: acc.chunks + cur.total,
        vectorized: acc.vectorized + cur.vectorized,
        currentModelVectorized: acc.currentModelVectorized + cur.currentModelVectorized,
      }),
      { chunks: 0, vectorized: 0, currentModelVectorized: 0 },
    )

    return {
      pgvector: this.dbMeta.pgvector,
      pgTrgm: this.dbMeta.pgTrgm,
      provider: embStatus.provider,
      modelTag: embStatus.modelTag,
      modelState: embStatus.modelState,
      ...(embStatus.downloadProgress !== undefined ? { downloadProgress: embStatus.downloadProgress } : {}),
      ...(embStatus.degradedReason ? { degradedReason: embStatus.degradedReason } : {}),
      totals,
      bySource,
      sync: this.ingestion.getSyncProgress(),
    }
  }

  @Post('search')
  async search(@Body() body: RagSearchRequest): Promise<RagSearchResponse> {
    const query = typeof body?.query === 'string' ? body.query.trim() : ''
    const imageAssetId = typeof body?.imageAssetId === 'string' ? body.imageAssetId.trim() : ''
    if (!query && !imageAssetId) {
      throw new BadRequestException('query 或 imageAssetId 至少需要提供一个')
    }
    let mode: RagSearchMode | undefined
    if (body?.mode !== undefined) {
      if (typeof body.mode !== 'string' || !VALID_MODE_SET.has(body.mode)) {
        throw new BadRequestException(`无效的检索模式：${String(body.mode)}`)
      }
      mode = body.mode as RagSearchMode
    }
    let sources: RagSourceType[] | undefined
    if (body?.sources !== undefined) {
      if (!Array.isArray(body.sources) || body.sources.some(s => typeof s !== 'string' || !VALID_SOURCE_SET.has(s))) {
        throw new BadRequestException('sources 必须为合法的知识来源类型数组')
      }
      sources = body.sources
    }
    let limit: number | undefined
    if (body?.limit !== undefined) {
      if (typeof body.limit !== 'number' || !Number.isFinite(body.limit) || body.limit < 1 || body.limit > 30) {
        throw new BadRequestException('limit 必须为 1～30 之间的有限数字')
      }
      limit = Math.floor(body.limit)
    }
    return this.searchService.search({
      ...body,
      query,
      ...(imageAssetId ? { imageAssetId } : {}),
      ...(mode ? { mode } : {}),
      ...(sources ? { sources } : {}),
      ...(limit !== undefined ? { limit } : {}),
    })
  }

  @Post('sync')
  async sync(
    @Body() body: RagSyncRequest = {},
    @Query('await') waitFlag?: string,
  ): Promise<RagSyncProgress> {
    const promise = this.ingestion.startSync(body ?? {})
    if (waitFlag === '1' || waitFlag === 'true') {
      return promise
    }
    return this.ingestion.getSyncProgress()
  }

  @Post('sync/cancel')
  cancelSync(): RagSyncProgress {
    return this.ingestion.cancel()
  }
}
