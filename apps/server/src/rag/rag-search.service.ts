import fs from 'node:fs/promises'
import { BadRequestException, ForbiddenException, Inject, Injectable, Logger, Optional } from '@nestjs/common'
import { sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import type {
  AssetItemDto,
  RagSearchHit,
  RagSearchMode,
  RagSearchRequest,
  RagSearchResponse,
  RagSourceType,
} from '@atelier/shared'
import { AssetsService } from '../assets/assets.service.js'
import { DB_META, DRIZZLE } from '../database/database.module.js'
import type { AtelierDb, DatabaseMeta } from '../database/database.module.js'
import { WorkbenchService } from '../workbench/workbench.service.js'
import { EmbeddingService } from './embedding/embedding.service.js'
import { EmbeddingBusyError, formatPgVectorLiteral } from './embedding/embedding.types.js'
import type { EmbedQueryOptions } from './embedding/embedding.types.js'

const RRF_K = 60
const CANDIDATE_LIMIT = 30
const MAX_TERMS = 10
const DEFAULT_HYBRID_QUERY_TIMEOUT_MS = 1_500
const VECTOR_ONLY_QUERY_TIMEOUT_MS = 8_000

function resolveHybridQueryTimeoutMs(): number {
  const raw = Number(process.env.ATELIER_RAG_QUERY_TIMEOUT_MS)
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_HYBRID_QUERY_TIMEOUT_MS
}

interface RawChunkRow {
  id: string
  source_type: RagSourceType
  source_id: string
  pack: string | null
  title: string
  content: string
  metadata: Record<string, unknown> | string | null
}

function escapeLike(raw: string): string {
  return raw.replace(/[\\%_]/g, ch => `\\${ch}`)
}

export function tokenizeSearchTerms(query: string): string[] {
  const trimmed = query.trim()
  if (!trimmed) return []

  const terms: string[] = []
  const seen = new Set<string>()
  const push = (t: string) => {
    const norm = t.trim().toLowerCase()
    if (!norm || seen.has(norm) || terms.length >= MAX_TERMS) return
    seen.add(norm)
    terms.push(norm)
  }

  // 1) English / alphanumeric tokens
  for (const m of trimmed.matchAll(/[a-z0-9_.-]{2,}/gi)) {
    push(m[0])
  }

  // 2) Full CJK runs first, then overlapping 2-grams for partial CJK recall
  const cjkRuns: string[] = []
  for (const m of trimmed.matchAll(/[\u4e00-\u9fff]+/g)) {
    const run = m[0]
    cjkRuns.push(run)
    if (run.length >= 2) push(run)
  }
  for (const run of cjkRuns) {
    if (run.length > 2) {
      for (let i = 0; i <= run.length - 2; i++) {
        push(run.slice(i, i + 2))
      }
    }
  }

  if (terms.length === 0) push(trimmed)
  return terms
}

function parseMetadata(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>
  }
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      // ignore invalid json
    }
  }
  return {}
}

function makeSnippet(content: string, maxLen = 280): string {
  const flat = content.replace(/\s+/g, ' ').trim()
  if (flat.length <= maxLen) return flat
  return `${flat.slice(0, maxLen - 1)}…`
}

export function extractRows<T>(res: unknown): T[] {
  if (Array.isArray(res)) return res as T[]
  if (res && typeof res === 'object' && 'rows' in res && Array.isArray((res as { rows: unknown }).rows)) {
    return (res as { rows: T[] }).rows
  }
  return []
}

@Injectable()
export class RagSearchService {
  private readonly logger = new Logger(RagSearchService.name)

  constructor(
    @Inject(DRIZZLE) private readonly db: AtelierDb,
    @Inject(DB_META) private readonly dbMeta: DatabaseMeta,
    @Inject(EmbeddingService) private readonly embedding: EmbeddingService,
    @Optional() @Inject(AssetsService) private readonly assets?: AssetsService,
    @Optional() @Inject(WorkbenchService) private readonly workbench?: WorkbenchService,
  ) {}

  async search(req: RagSearchRequest): Promise<RagSearchResponse> {
    const started = Date.now()
    const requestedMode: RagSearchMode = req.mode ?? 'hybrid'
    const rawLimit = typeof req.limit === 'number' && Number.isFinite(req.limit) ? req.limit : 8
    const limit = Math.max(1, Math.min(30, Math.floor(rawLimit)))
    let effectiveQuery = (req.query ?? '').trim()
    let degradedReason: string | undefined

    // 0) Resolve & authorize imageAssetId UPFRONT so security/validation errors propagate cleanly
    //    and lexical-only / pgvector=false / fallback paths always have asset metadata available.
    let resolvedAsset: AssetItemDto | undefined
    let assetFallbackText = ''
    if (req.imageAssetId && req.imageAssetId.trim() !== '') {
      if (!this.assets) {
        throw new BadRequestException('资产服务未就绪，无法解析 imageAssetId')
      }
      const asset = await this.assets.getById(req.imageAssetId.trim())
      if (asset.trashedAt) {
        throw new BadRequestException('引用的资产已移入回收站，拒绝读取')
      }
      if (this.workbench && !this.workbench.isAuthorizedPath(asset.filePath)) {
        throw new ForbiddenException('拒绝读取未授权路径内的图片资产')
      }
      resolvedAsset = asset
      assetFallbackText = [asset.positivePrompt, asset.workflowId, asset.checkpoint]
        .filter(Boolean)
        .join(' ')
        .trim()
    }

    const mergeFallbackQuery = (): void => {
      if (!assetFallbackText) return
      if (!effectiveQuery) {
        effectiveQuery = assetFallbackText
      } else if (!effectiveQuery.includes(assetFallbackText)) {
        effectiveQuery = `${effectiveQuery} ${assetFallbackText}`
      }
    }

    const filterConditions = this.buildFilterConditions(req)

    let denseRows: RawChunkRow[] = []
    let lexicalRows: RawChunkRow[] = []
    let denseExecuted = false
    let lexicalExecuted = false
    let activeModelTag: string | null = await this.embedding.getCurrentModelTag()

    // 1) Dense Vector Leg
    if (requestedMode !== 'lexical' && this.dbMeta.pgvector && activeModelTag) {
      const queryOpts: EmbedQueryOptions = {
        skipIfLoading: true,
        timeoutMs: requestedMode === 'vector'
          ? VECTOR_ONLY_QUERY_TIMEOUT_MS
          : resolveHybridQueryTimeoutMs(),
      }
      try {
        const denseRes = await this.runDenseLeg(
          effectiveQuery,
          resolvedAsset,
          assetFallbackText,
          filterConditions,
          queryOpts,
        )
        if (denseRes) {
          denseRows = denseRes.rows
          denseExecuted = true
          activeModelTag = denseRes.modelTag
          if (denseRes.usedMetadataFallback) mergeFallbackQuery()
          if (denseRes.note) degradedReason = denseRes.note
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        degradedReason = msg
        if (err instanceof EmbeddingBusyError) {
          this.logger.debug(`RAG 向量检索快速降级为词法检索: ${msg}`)
        } else {
          this.logger.warn(`RAG 向量检索降级为词法检索: ${msg}`)
        }
        if (resolvedAsset) mergeFallbackQuery()
      }
    } else if (requestedMode !== 'lexical') {
      if (!this.dbMeta.pgvector) {
        degradedReason = '当前数据库未启用 pgvector，已降级为词法检索'
      } else {
        const st = await this.embedding.getStatus()
        if (st.degradedReason) degradedReason = st.degradedReason
      }
      if (resolvedAsset) mergeFallbackQuery()
    } else if (resolvedAsset) {
      mergeFallbackQuery()
    }

    // 2) Lexical Leg
    if (requestedMode !== 'vector' && effectiveQuery !== '') {
      lexicalRows = await this.runLexicalLeg(effectiveQuery, filterConditions)
      lexicalExecuted = true
    }

    // 3) RRF Fusion
    const hits = this.fuseRrf(denseRows, lexicalRows, limit)
    const modeUsed: RagSearchMode = denseExecuted && lexicalExecuted
      ? 'hybrid'
      : denseExecuted
        ? 'vector'
        : 'lexical'

    return {
      hits,
      modeUsed,
      embeddingModel: activeModelTag,
      tookMs: Date.now() - started,
      ...(degradedReason ? { degradedReason } : {}),
    }
  }

  private buildFilterConditions(req: RagSearchRequest): SQL[] {
    const conds: SQL[] = []
    if (Array.isArray(req.sources) && req.sources.length > 0) {
      const vals = sql.join(req.sources.map(s => sql`${s}`), sql`, `)
      conds.push(sql`source_type IN (${vals})`)
    }
    if (typeof req.pack === 'string' && req.pack.trim() !== '') {
      conds.push(sql`pack = ${req.pack.trim()}`)
    }
    if (req.enabledOnly) {
      conds.push(sql`(source_type != 'workflow' OR COALESCE((metadata->>'enabled')::boolean, true) = true)`)
    }
    if (req.starredOnly) {
      conds.push(sql`(source_type != 'asset_recipe' OR COALESCE((metadata->>'favorite')::boolean, false) = true)`)
    }
    if (typeof req.inputKind === 'string' && req.inputKind.trim() !== '') {
      const jsonNeedle = JSON.stringify([req.inputKind.trim()])
      conds.push(sql`(metadata->'inputKinds' @> ${jsonNeedle}::jsonb)`)
    }
    return conds
  }

  private async runDenseLeg(
    query: string,
    resolvedAsset: AssetItemDto | undefined,
    assetFallbackText: string,
    filterConditions: SQL[],
    queryOpts: EmbedQueryOptions,
  ): Promise<{ rows: RawChunkRow[]; modelTag: string; usedMetadataFallback?: boolean; note?: string } | null> {
    let embedded: { vector: number[]; modelTag: string } | null = null
    let usedMetadataFallback = false
    let note: string | undefined

    if (resolvedAsset) {
      const status = await this.embedding.getStatus()
      if (status.supportsImage) {
        try {
          const bytes = await fs.readFile(resolvedAsset.filePath)
          embedded = await this.embedding.embedImage(bytes, resolvedAsset.mime)
        } catch (err) {
          note = `图片多模态向量失败（${err instanceof Error ? err.message : String(err)}），已自动回退资产元数据检索`
          usedMetadataFallback = true
          const combined = [query, assetFallbackText].filter(Boolean).join(' ').trim()
          if (combined) {
            embedded = await this.embedding.embedQuery(combined, undefined, queryOpts)
          }
        }
      } else {
        usedMetadataFallback = true
        note = '当前 Embedding 模型不支持原生图片向量，已自动使用该资产的提示词与工作流元数据检索'
        const combined = [query, assetFallbackText].filter(Boolean).join(' ').trim()
        if (combined) {
          embedded = await this.embedding.embedQuery(combined, undefined, queryOpts)
        }
      }
    } else if (query !== '') {
      embedded = await this.embedding.embedQuery(query, undefined, queryOpts)
    }

    if (!embedded) return null

    const vecLit = formatPgVectorLiteral(embedded.vector)
    const whereParts: SQL[] = [
      sql`embedding IS NOT NULL`,
      sql`embedding_model = ${embedded.modelTag}`,
      ...filterConditions,
    ]
    const whereClause = sql.join(whereParts, sql` AND `)

    const raw = await this.db.execute(sql`
      SELECT id, source_type, source_id, pack, title, content, metadata
      FROM rag_chunks
      WHERE ${whereClause}
      ORDER BY embedding <=> ${vecLit}::vector ASC
      LIMIT ${CANDIDATE_LIMIT}
    `)
    return {
      rows: extractRows<RawChunkRow>(raw),
      modelTag: embedded.modelTag,
      usedMetadataFallback,
      note,
    }
  }

  private async runLexicalLeg(query: string, filterConditions: SQL[]): Promise<RawChunkRow[]> {
    const terms = tokenizeSearchTerms(query)
    if (terms.length === 0) return []

    const likeConds = terms.map(t => sql`search_text ILIKE ${`%${escapeLike(t)}%`} ESCAPE '\\'`)
    const matchParts: SQL[] = [...likeConds]
    if (this.dbMeta.pgTrgm) {
      matchParts.push(sql`word_similarity(${query}, search_text) > 0.25`)
    }

    const scoreParts = terms.map(t => {
      const pat = `%${escapeLike(t)}%`
      return sql`(CASE WHEN title ILIKE ${pat} ESCAPE '\\' THEN 1.5 WHEN search_text ILIKE ${pat} ESCAPE '\\' THEN 1.0 ELSE 0.0 END)`
    })
    const termScoreExpr = sql`((${sql.join(scoreParts, sql` + `)}) / ${terms.length})`
    const fullScoreExpr = this.dbMeta.pgTrgm
      ? sql`(${termScoreExpr} + GREATEST(word_similarity(${query}, search_text), similarity(search_text, ${query})))`
      : termScoreExpr

    const whereParts: SQL[] = [
      sql`(${sql.join(matchParts, sql` OR `)})`,
      ...filterConditions,
    ]
    const whereClause = sql.join(whereParts, sql` AND `)

    const raw = await this.db.execute(sql`
      SELECT id, source_type, source_id, pack, title, content, metadata
      FROM rag_chunks
      WHERE ${whereClause}
      ORDER BY ${fullScoreExpr} DESC, updated_at DESC
      LIMIT ${CANDIDATE_LIMIT}
    `)
    return extractRows<RawChunkRow>(raw)
  }

  private fuseRrf(denseRows: RawChunkRow[], lexicalRows: RawChunkRow[], limit: number): RagSearchHit[] {
    const map = new Map<string, {
      row: RawChunkRow
      vectorRank?: number
      lexicalRank?: number
      score: number
    }>()

    denseRows.forEach((row, idx) => {
      const rank = idx + 1
      map.set(row.id, {
        row,
        vectorRank: rank,
        score: 1 / (RRF_K + rank),
      })
    })

    lexicalRows.forEach((row, idx) => {
      const rank = idx + 1
      const add = 1 / (RRF_K + rank)
      const prev = map.get(row.id)
      if (prev) {
        prev.lexicalRank = rank
        prev.score += add
      } else {
        map.set(row.id, {
          row,
          lexicalRank: rank,
          score: add,
        })
      }
    })

    return [...map.values()]
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map(item => ({
        id: item.row.id,
        sourceType: item.row.source_type,
        sourceId: item.row.source_id,
        pack: item.row.pack,
        title: item.row.title,
        snippet: makeSnippet(item.row.content),
        score: Number(item.score.toFixed(6)),
        matchedBy: item.vectorRank && item.lexicalRank
          ? 'hybrid'
          : item.vectorRank
            ? 'vector'
            : 'lexical',
        ...(item.vectorRank ? { vectorRank: item.vectorRank } : {}),
        ...(item.lexicalRank ? { lexicalRank: item.lexicalRank } : {}),
        metadata: parseMetadata(item.row.metadata),
      }))
  }
}
