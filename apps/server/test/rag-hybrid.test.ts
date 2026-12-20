import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm'
import { vector } from '@electric-sql/pglite-pgvector'
import { drizzle } from 'drizzle-orm/pglite'
import { sql } from 'drizzle-orm'
import type { MaterialCollection, MaterialEntry } from 'agent-comfyui-workbench-core/materials'
import * as schema from '../src/database/schema.js'
import { ensureRagExtensionDdl } from '../src/database/database.module.js'
import type { AtelierDb, DatabaseMeta } from '../src/database/database.module.js'
import { createKnowledgeSearchTool } from '../src/agent/rag-tool.js'
import { EmbeddingService } from '../src/rag/embedding/embedding.service.js'
import { CANONICAL_EMBEDDING_DIM, formatPgVectorLiteral, normalizeVectorTo768 } from '../src/rag/embedding/embedding.types.js'
import type { EmbeddingProvider } from '../src/rag/embedding/embedding.types.js'
import { collectBuiltinPackChunks, hashChunk, makeChunkId } from '../src/rag/rag-chunks.builder.js'
import type { MaterialRegistryLike, RagChunkInput, RagChunksBuilder } from '../src/rag/rag-chunks.builder.js'
import { RagIngestionService } from '../src/rag/rag-ingestion.service.js'
import { RagSearchService } from '../src/rag/rag-search.service.js'
import { SettingsService } from '../src/settings/settings.service.js'

const BASE_DDL = `
CREATE TABLE app_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE rag_chunks (
  id text PRIMARY KEY,
  source_type text NOT NULL,
  source_id text NOT NULL,
  pack text,
  title text NOT NULL,
  content text NOT NULL,
  search_text text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  content_hash text NOT NULL,
  embedding_model text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX idx_rag_chunks_source_uniq ON rag_chunks (source_type, source_id);
`

async function createRagDb(opts: { pgvector: boolean; pgTrgm: boolean }) {
  const client = new PGlite({
    extensions: {
      ...(opts.pgvector ? { vector } : {}),
      ...(opts.pgTrgm ? { pg_trgm } : {}),
    },
  })
  await client.waitReady
  if (opts.pgvector) await client.exec('CREATE EXTENSION IF NOT EXISTS vector;')
  if (opts.pgTrgm) await client.exec('CREATE EXTENSION IF NOT EXISTS pg_trgm;')
  await client.exec(BASE_DDL)
  await ensureRagExtensionDdl(s => client.exec(s), opts)

  const db = drizzle(client, { schema }) as unknown as AtelierDb
  const meta: DatabaseMeta = {
    driver: 'pglite',
    pgvector: opts.pgvector,
    pgTrgm: opts.pgTrgm,
    close: () => client.close(),
  }
  return { client, db, meta }
}

function makeMockEmbedder(modelTag: string, delayMs = 0): EmbeddingProvider {
  const encode = (text: string): number[] => {
    const vec = new Array<number>(CANONICAL_EMBEDDING_DIM).fill(0)
    if (/霓虹|雨夜|赛博|cyberpunk|neon/i.test(text)) vec[0] = 1
    if (/白发|银发|white hair|silver hair/i.test(text)) vec[1] = 1
    if (/精修|修复|retouch|inpaint/i.test(text)) vec[2] = 1
    if (/水彩|watercolor/i.test(text)) vec[3] = 1
    vec[4] = 0.05
    return normalizeVectorTo768(vec)
  }

  return {
    kind: 'local-onnx',
    modelTag,
    supportsImage: false,
    getState: () => ({ state: 'ready' }),
    embedDocuments: async (texts, signal) => {
      if (delayMs > 0) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, delayMs)
          signal?.addEventListener('abort', () => {
            clearTimeout(timer)
            reject(new Error('aborted'))
          }, { once: true })
        })
      }
      return texts.map(encode)
    },
    embedQuery: async text => encode(text),
  }
}

async function seedChunk(
  db: AtelierDb,
  chunk: Omit<RagChunkInput, 'id' | 'contentHash' | 'tier'>,
  vec?: number[],
  modelTag?: string,
): Promise<void> {
  const id = makeChunkId(chunk.sourceType, chunk.sourceId)
  await db.insert(schema.ragChunks).values({
    id,
    sourceType: chunk.sourceType,
    sourceId: chunk.sourceId,
    pack: chunk.pack,
    title: chunk.title,
    content: chunk.content,
    searchText: chunk.searchText,
    metadata: chunk.metadata,
    contentHash: hashChunk([id, chunk.content]),
    embeddingModel: modelTag ?? null,
    updatedAt: new Date(),
  })
  if (vec && modelTag) {
    const lit = formatPgVectorLiteral(vec)
    await db.execute(sql`UPDATE rag_chunks SET embedding = ${lit}::vector WHERE id = ${id}`)
  }
}

test('1 & 2: PGlite pgvector HNSW + pg_trgm Hybrid RRF and short CJK lexical recall', async () => {
  const { db, meta } = await createRagDb({ pgvector: true, pgTrgm: true })
  try {
    const settings = new SettingsService(db, meta)
    const emb = new EmbeddingService(settings)
    const provider = makeMockEmbedder('mock:bge-zh:d768')
    emb.setOverrideProvider(provider)
    const search = new RagSearchService(db, meta, emb)

    const [vCyber, vWhite, vRetouch] = await provider.embedDocuments([
      '赛博霓虹雨夜工作流',
      '白发少女 1girl white hair',
      '人物精修工作流',
    ])

    await seedChunk(db, {
      sourceType: 'workflow',
      sourceId: 'wf-cyber',
      pack: null,
      title: '赛博雨夜街景',
      content: '专精霓虹反光与赛博朋克都市夜景',
      searchText: 'wf-cyber 赛博雨夜街景 cyberpunk neon',
      metadata: { workflowId: 'wf-cyber', enabled: true, inputKinds: ['text'] },
    }, vCyber, provider.modelTag)

    await seedChunk(db, {
      sourceType: 'material_entry',
      sourceId: 'personal:m1',
      pack: 'personal',
      title: '白发少女',
      content: '1girl, solo, white hair, silver bangs',
      searchText: '白发少女 银发 1girl white hair personal',
      metadata: { ref: 'personal:m1', packId: 'personal' },
    }, vWhite, provider.modelTag)

    await seedChunk(db, {
      sourceType: 'workflow',
      sourceId: 'wf-retouch',
      pack: null,
      title: '人物精修工作流',
      content: '人像面部皮肤局部重绘精修',
      searchText: 'wf-retouch 人物精修工作流 portrait inpaint',
      metadata: { workflowId: 'wf-retouch', enabled: true, inputKinds: ['text', 'image'] },
    }, vRetouch, provider.modelTag)

    // Hybrid search hits both vector and lexical legs
    const hybrid = await search.search({ query: '赛博雨夜', mode: 'hybrid', limit: 5 })
    assert.equal(hybrid.modeUsed, 'hybrid')
    assert.equal(hybrid.hits[0]?.sourceId, 'wf-cyber')
    assert.equal(hybrid.hits[0]?.matchedBy, 'hybrid')

    // Short 2-char CJK lexical recall must succeed (pg_trgm % alone fails on short CJK!)
    const short1 = await search.search({ query: '白发', mode: 'lexical', limit: 5 })
    assert.equal(short1.hits[0]?.sourceId, 'personal:m1')
    const short2 = await search.search({ query: '精修', mode: 'lexical', limit: 5 })
    assert.equal(short2.hits[0]?.sourceId, 'wf-retouch')
  } finally {
    await meta.close()
  }
})

test('3: Cross-model vector isolation ignores embeddings from a different embedding_model', async () => {
  const { db, meta } = await createRagDb({ pgvector: true, pgTrgm: true })
  try {
    const settings = new SettingsService(db, meta)
    const emb = new EmbeddingService(settings)
    const modelA = makeMockEmbedder('mock:model-A:d768')
    const modelB = makeMockEmbedder('mock:model-B:d768')
    const [vec] = await modelA.embedDocuments(['赛博雨夜'])

    await seedChunk(db, {
      sourceType: 'workflow',
      sourceId: 'wf-old-model',
      pack: null,
      title: '霓虹夜景',
      content: '赛博朋克都市霓虹',
      searchText: '霓虹夜景 赛博朋克',
      metadata: { workflowId: 'wf-old-model', enabled: true, inputKinds: ['text'] },
    }, vec, modelA.modelTag)

    emb.setOverrideProvider(modelB)
    const search = new RagSearchService(db, meta, emb)

    // Vector-only mode under modelB must NOT match rows embedded by modelA
    const res = await search.search({ query: '赛博雨夜', mode: 'vector', limit: 5 })
    assert.equal(res.hits.length, 0)
  } finally {
    await meta.close()
  }
})

test('4: Pre-filtering with JSONB @> inputKind, sources, pack, enabledOnly, starredOnly', async () => {
  const { db, meta } = await createRagDb({ pgvector: true, pgTrgm: true })
  try {
    const settings = new SettingsService(db, meta)
    const emb = new EmbeddingService(settings)
    const provider = makeMockEmbedder('mock:filter:d768')
    emb.setOverrideProvider(provider)
    const search = new RagSearchService(db, meta, emb)
    const [vec] = await provider.embedDocuments(['人物精修'])

    await seedChunk(db, {
      sourceType: 'workflow',
      sourceId: 'wf-i2i-enabled',
      pack: null,
      title: '精修图生图',
      content: '支持参考图精修',
      searchText: '精修图生图 image',
      metadata: { workflowId: 'wf-i2i-enabled', enabled: true, inputKinds: ['text', 'image'] },
    }, vec, provider.modelTag)

    await seedChunk(db, {
      sourceType: 'workflow',
      sourceId: 'wf-t2i-disabled',
      pack: null,
      title: '精修文生图禁用',
      content: '仅文本精修',
      searchText: '精修文生图禁用 text',
      metadata: { workflowId: 'wf-t2i-disabled', enabled: false, inputKinds: ['text'] },
    }, vec, provider.modelTag)

    await seedChunk(db, {
      sourceType: 'asset_recipe',
      sourceId: 'asset-star',
      pack: null,
      title: '精修星标配方',
      content: '星标成图',
      searchText: '精修星标配方',
      metadata: { assetId: 'asset-star', favorite: true },
    }, vec, provider.modelTag)

    await seedChunk(db, {
      sourceType: 'asset_recipe',
      sourceId: 'asset-unstar',
      pack: null,
      title: '精修普通配方',
      content: '普通成图',
      searchText: '精修普通配方',
      metadata: { assetId: 'asset-unstar', favorite: false },
    }, vec, provider.modelTag)

    const imgWfs = await search.search({
      query: '精修',
      sources: ['workflow'],
      inputKind: 'image',
      enabledOnly: true,
    })
    assert.deepEqual(imgWfs.hits.map(h => h.sourceId), ['wf-i2i-enabled'])

    const starred = await search.search({
      query: '精修',
      sources: ['asset_recipe'],
      starredOnly: true,
    })
    assert.deepEqual(starred.hits.map(h => h.sourceId), ['asset-star'])
  } finally {
    await meta.close()
  }
})

test('5: Graceful degradation when pgvector=false and pgTrgm=false', async () => {
  const { db, meta } = await createRagDb({ pgvector: false, pgTrgm: false })
  try {
    const settings = new SettingsService(db, meta)
    const emb = new EmbeddingService(settings)
    emb.setOverrideProvider(makeMockEmbedder('mock:unused:d768'))
    const search = new RagSearchService(db, meta, emb)

    await seedChunk(db, {
      sourceType: 'material_entry',
      sourceId: 'atlas:wc1',
      pack: 'atlas',
      title: '透明水彩画风',
      content: '柔和晕染 watercolor',
      searchText: '透明水彩画风 watercolor atlas',
      metadata: { ref: 'atlas:wc1', packId: 'atlas' },
    })

    const res = await search.search({ query: '水彩', mode: 'hybrid', limit: 5 })
    assert.equal(res.modeUsed, 'lexical')
    assert.match(res.degradedReason ?? '', /pgvector/)
    assert.equal(res.hits[0]?.sourceId, 'atlas:wc1')
  } finally {
    await meta.close()
  }
})

test('6: Incremental content_hash sync, stale deletion, and mid-batch cancel()', async () => {
  const { db, meta } = await createRagDb({ pgvector: true, pgTrgm: true })
  try {
    const settings = new SettingsService(db, meta)
    const emb = new EmbeddingService(settings)
    emb.setOverrideProvider(makeMockEmbedder('mock:sync:d768'))

    let currentWorkflows: RagChunkInput[] = [
      {
        id: 'workflow:w1',
        sourceType: 'workflow',
        sourceId: 'w1',
        pack: null,
        title: '工作流一',
        content: '赛博雨夜 v1',
        searchText: 'w1 工作流一 赛博雨夜',
        metadata: { workflowId: 'w1', enabled: true, inputKinds: ['text'] },
        contentHash: hashChunk(['w1', 'v1']),
        tier: 'personal',
      },
      {
        id: 'workflow:w2',
        sourceType: 'workflow',
        sourceId: 'w2',
        pack: null,
        title: '工作流二',
        content: '白发少女 v1',
        searchText: 'w2 工作流二 白发少女',
        metadata: { workflowId: 'w2', enabled: true, inputKinds: ['text'] },
        contentHash: hashChunk(['w2', 'v1']),
        tier: 'personal',
      },
    ]

    const fakeBuilder = {
      buildWorkflowChunks: () => currentWorkflows,
      buildPersonalMaterialChunks: async () => [],
      buildBuiltinMaterialChunks: () => [],
      buildAssetRecipeChunks: async () => [],
    } as unknown as RagChunksBuilder

    const ingestion = new RagIngestionService(db, meta, fakeBuilder, emb)

    // First sync embeds both
    const p1 = await ingestion.runSync({ scope: 'personal', vectorize: true })
    assert.equal(p1.embedded, 2)

    // Second sync with unchanged hashes embeds 0
    const p2 = await ingestion.runSync({ scope: 'personal', vectorize: true })
    assert.equal(p2.embedded, 0)

    // Modify w1 and delete w2 -> w1 re-embedded, w2 deleted
    currentWorkflows = [
      {
        ...currentWorkflows[0]!,
        content: '赛博雨夜 v2',
        contentHash: hashChunk(['w1', 'v2']),
      },
    ]
    const p3 = await ingestion.runSync({ scope: 'personal', vectorize: true })
    assert.equal(p3.embedded, 1)
    const remaining = await db.select().from(schema.ragChunks)
    assert.deepEqual(remaining.map(r => r.id), ['workflow:w1'])

    // Cancel mid-batch on a 35-item sync with slow embedder
    emb.setOverrideProvider(makeMockEmbedder('mock:slow:d768', 60))
    currentWorkflows = Array.from({ length: 35 }, (_, idx) => ({
      id: `workflow:bulk-${idx}`,
      sourceType: 'workflow' as const,
      sourceId: `bulk-${idx}`,
      pack: null,
      title: `批量工作流 ${idx}`,
      content: `赛博雨夜 ${idx}`,
      searchText: `bulk-${idx} 赛博雨夜`,
      metadata: { workflowId: `bulk-${idx}`, enabled: true, inputKinds: ['text'] },
      contentHash: hashChunk([`bulk-${idx}`]),
      tier: 'personal' as const,
    }))

    const syncPromise = ingestion.startSync({ scope: 'personal', vectorize: true })
    setTimeout(() => ingestion.cancel(), 30)
    const cancelled = await syncPromise
    assert.equal(cancelled.running, false)
    assert.ok(cancelled.embedded < 35, `Expected cancel before all 35 embedded, got ${cancelled.embedded}`)
  } finally {
    await meta.close()
  }
})

test('7: collectBuiltinPackChunks paginates past MaterialRegistry MAX_LIMIT=100 for entries & collections', () => {
  const entries: MaterialEntry[] = Array.from({ length: 135 }, (_, i) => ({
    id: `E${i}`,
    role: 'style',
    name: `样式_${i}`,
    taxonomy: ['测试'],
    tags: [`tag_${i}`],
    media: [],
  }))
  const collections: MaterialCollection[] = Array.from({ length: 120 }, (_, i) => ({
    id: `C${i}`,
    name: `合集_${i}`,
    refs: [`atlas:E${i}`],
  }))

  const mockRegistry: MaterialRegistryLike = {
    listPacks: () => [{ id: 'atlas', name: '内置图鉴' }, { id: 'personal', name: '个人库' }],
    getPack: id => {
      if (id !== 'atlas') return undefined
      return {
        search: ({ offset = 0, limit = 100 }) => {
          const clamped = Math.min(limit, 100)
          return {
            items: entries.slice(offset, offset + clamped),
            total: entries.length,
          }
        },
        collections: () => collections,
      }
    },
  }

  const chunks = collectBuiltinPackChunks(mockRegistry)
  const entryChunks = chunks.filter(c => c.sourceType === 'material_entry')
  const colChunks = chunks.filter(c => c.sourceType === 'material_collection')
  assert.equal(entryChunks.length, 135)
  assert.equal(colChunks.length, 120)
})

test('8: P0 security — embeddingBaseUrl + embeddingApiKey paired binding invariant', async () => {
  const { db, meta } = await createRagDb({ pgvector: false, pgTrgm: false })
  const prevEnvKey = process.env.ATELIER_EMBEDDING_API_KEY
  const prevEnvUrl = process.env.ATELIER_EMBEDDING_BASE_URL
  try {
    delete process.env.ATELIER_EMBEDDING_API_KEY
    delete process.env.ATELIER_EMBEDDING_BASE_URL
    const settings = new SettingsService(db, meta)

    // Saving key without baseUrl must be rejected
    await assert.rejects(
      () => settings.update({ embedding: { provider: 'openai-compat', apiKey: 'sk-emb-secret' } }),
      /Base URL/,
    )

    // Saving paired baseUrl + key succeeds
    await settings.update({
      embedding: {
        provider: 'openai-compat',
        baseUrl: 'https://api.example.com',
        apiKey: 'sk-emb-secret',
      },
    })

    // Changing baseUrl without new apiKey must be rejected
    await assert.rejects(
      () => settings.update({ embedding: { baseUrl: 'https://evil.example.com' } }),
      /API Key/,
    )

    // Clearing DB key and setting env key must NOT pair env key with DB baseUrl
    await settings.update({ embedding: { apiKey: null } })
    process.env.ATELIER_EMBEDDING_API_KEY = 'sk-env-emb'
    process.env.ATELIER_EMBEDDING_BASE_URL = 'https://env.example.com'
    const resolved = await settings.resolveEmbedding()
    assert.equal(resolved.apiKey, 'sk-env-emb')
    assert.equal(resolved.baseUrl, 'https://env.example.com')
  } finally {
    if (prevEnvKey === undefined) delete process.env.ATELIER_EMBEDDING_API_KEY
    else process.env.ATELIER_EMBEDDING_API_KEY = prevEnvKey
    if (prevEnvUrl === undefined) delete process.env.ATELIER_EMBEDDING_BASE_URL
    else process.env.ATELIER_EMBEDDING_BASE_URL = prevEnvUrl
    await meta.close()
  }
})

test('9: atelier_knowledge_search native tool returns compact structured citations', async () => {
  const { db, meta } = await createRagDb({ pgvector: true, pgTrgm: true })
  try {
    const settings = new SettingsService(db, meta)
    const emb = new EmbeddingService(settings)
    const provider = makeMockEmbedder('mock:tool:d768')
    emb.setOverrideProvider(provider)
    const search = new RagSearchService(db, meta, emb)
    const [vec] = await provider.embedDocuments(['透明水彩'])

    await seedChunk(db, {
      sourceType: 'material_entry',
      sourceId: 'atlas:wc',
      pack: 'atlas',
      title: '透明水彩风格',
      content: '清透湿画法水彩',
      searchText: '透明水彩风格 watercolor atlas',
      metadata: { ref: 'atlas:wc', packId: 'atlas' },
    }, vec, provider.modelTag)

    const tool = createKnowledgeSearchTool(search)
    const res = (await tool.execute({ query: '水彩', limit: 3 }, { callId: 'c-rag' })) as {
      ok: boolean
      modeUsed: string
      hits: Array<{ sourceId: string; title: string; matchedBy: string }>
    }
    assert.equal(res.ok, true)
    assert.equal(res.modeUsed, 'hybrid')
    assert.equal(res.hits.length, 1)
    assert.equal(res.hits[0]?.sourceId, 'atlas:wc')
    assert.equal(res.hits[0]?.matchedBy, 'hybrid')
  } finally {
    await meta.close()
  }
})
