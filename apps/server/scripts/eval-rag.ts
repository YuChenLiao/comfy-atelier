import { PGlite } from '@electric-sql/pglite'
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm'
import { vector } from '@electric-sql/pglite-pgvector'
import { drizzle } from 'drizzle-orm/pglite'
import { sql } from 'drizzle-orm'
import type { RagSearchMode, RagSearchRequest, RagSourceType } from '@atelier/shared'
import * as schema from '../src/database/schema.js'
import { ensureRagExtensionDdl } from '../src/database/database.module.js'
import type { AtelierDb, DatabaseMeta } from '../src/database/database.module.js'
import { EmbeddingService } from '../src/rag/embedding/embedding.service.js'
import { CANONICAL_EMBEDDING_DIM, formatPgVectorLiteral, normalizeVectorTo768 } from '../src/rag/embedding/embedding.types.js'
import type { EmbeddingProvider } from '../src/rag/embedding/embedding.types.js'
import { LocalOnnxEmbedder } from '../src/rag/embedding/local-onnx.embedder.js'
import { RagSearchService } from '../src/rag/rag-search.service.js'
import { SettingsService } from '../src/settings/settings.service.js'

interface FixtureDoc {
  id: string
  sourceType: RagSourceType
  sourceId: string
  pack: string | null
  title: string
  content: string
  searchText: string
  metadata: Record<string, unknown>
}

interface BenchmarkQuery {
  label: string
  req: RagSearchRequest
  expectedIds: string[]
}

const SEMANTIC_CONCEPTS: Array<{ dims: number[]; patterns: RegExp[] }> = [
  { dims: [0, 1, 2], patterns: [/赛博|霓虹|雨夜|cyberpunk|neon|rain/i] },
  { dims: [3, 4, 5], patterns: [/白发|银发|红瞳|white hair|silver hair|red eyes|少女|1girl/i] },
  { dims: [6, 7, 8], patterns: [/精修|皮肤|人像|面部|portrait|retouch|inpaint|修复/i] },
  { dims: [9, 10, 11], patterns: [/放大|超分|高清|upscale|4x|ultrasharp|detail/i] },
  { dims: [12, 13, 14], patterns: [/图生图|参考图|重绘|img2img|i2i|denoise|image/i] },
  { dims: [15, 16, 17], patterns: [/赛璐璐|手绘|二次元|动漫|cel shading|anime|lineart/i] },
  { dims: [18, 19, 20], patterns: [/旗袍|汉服|古风|国风|qipao|cheongsam|hanfu/i] },
  { dims: [21, 22, 23], patterns: [/批量|多图|网格|batch|lora|grid|变体/i] },
  { dims: [24, 25, 26], patterns: [/音频|配音|语音|音乐|audio|tts|music/i] },
  { dims: [27, 28, 29], patterns: [/水彩|油画|厚涂|印象派|watercolor|oil painting|impasto/i] },
  { dims: [30, 31, 32], patterns: [/机甲|科幻|太空|飞船|mecha|sci-fi|spaceship/i] },
  { dims: [33, 34, 35], patterns: [/女仆|哥特|洋装|洛丽塔|maid|gothic|lolita/i] },
  { dims: [36, 37, 38], patterns: [/光影|逆光|丁达尔|夕阳|backlighting|rim light|sunset|golden hour/i] },
  { dims: [39, 40, 41], patterns: [/视频|动态|运镜|i2v|t2v|video|motion/i] },
]

function createSemanticMockProvider(): EmbeddingProvider {
  const encode = (text: string): number[] => {
    const vec = new Array<number>(CANONICAL_EMBEDDING_DIM).fill(0)
    let matched = false
    for (const concept of SEMANTIC_CONCEPTS) {
      if (concept.patterns.some(p => p.test(text))) {
        matched = true
        for (const d of concept.dims) vec[d] = (vec[d] ?? 0) + 1.0
      }
    }
    // Lightweight char-bigram hash projection into tail dims for tie-breaking
    const norm = text.toLowerCase().replace(/\s+/g, ' ')
    for (let i = 0; i < norm.length - 1; i++) {
      const code = (norm.charCodeAt(i) * 31 + norm.charCodeAt(i + 1)) % 700
      const idx = 60 + code
      vec[idx] = (vec[idx] ?? 0) + (matched ? 0.08 : 0.4)
    }
    return normalizeVectorTo768(vec)
  }

  return {
    kind: 'local-onnx',
    modelTag: 'mock:semantic-eval:d768',
    supportsImage: false,
    getState: () => ({ state: 'ready' }),
    embedDocuments: async texts => texts.map(encode),
    embedQuery: async text => encode(text),
  }
}

const FIXTURES: FixtureDoc[] = [
  {
    id: 'workflow:cyber-night-t2i',
    sourceType: 'workflow',
    sourceId: 'cyber-night-t2i',
    pack: null,
    title: '赛博雨夜街景文生图 (cyber-night-t2i)',
    content: '工作流：赛博雨夜街景文生图。专精霓虹灯光、湿滑路面反光与都市夜景，支持多 LoRA 组合与高步数采样。',
    searchText: 'cyber-night-t2i 赛博雨夜街景文生图 霓虹 城市 夜景 cyberpunk neon rain street text lora',
    metadata: { workflowId: 'cyber-night-t2i', enabled: true, inputKinds: ['text'] },
  },
  {
    id: 'workflow:portrait-retouch-i2i',
    sourceType: 'workflow',
    sourceId: 'portrait-retouch-i2i',
    pack: null,
    title: '人物精修重绘工作流 (portrait-retouch-i2i)',
    content: '工作流：人物精修重绘。基于参考图局部重绘与面部皮肤精修，支持低 denoise 保真修复。',
    searchText: 'portrait-retouch-i2i 人物精修重绘工作流 图生图 面部 修复 inpaint img2img retouch image',
    metadata: { workflowId: 'portrait-retouch-i2i', enabled: true, inputKinds: ['text', 'image'] },
  },
  {
    id: 'workflow:upscale-4x-tile',
    sourceType: 'workflow',
    sourceId: 'upscale-4x-tile',
    pack: null,
    title: '4x 分块超分放大 (upscale-4x-tile)',
    content: '工作流：4x 分块超分放大。支持图生图 UltraSharp 高清放大与细节增强，避免显存溢出。',
    searchText: 'upscale-4x-tile 4x 分块超分放大 图生图 高清 细节增强 upscale ultrasharp image detail',
    metadata: { workflowId: 'upscale-4x-tile', enabled: true, inputKinds: ['image', 'text'] },
  },
  {
    id: 'workflow:moss-i2i-cel-sft',
    sourceType: 'workflow',
    sourceId: 'moss-i2i-cel-sft',
    pack: null,
    title: '赛璐璐手绘动漫图生图 (moss-i2i-cel-sft)',
    content: '工作流：赛璐璐手绘动漫图生图。内置 cel shading 手绘线稿 LoRA 与柔光节点，适合批量多图 LoRA 变体测试。',
    searchText: 'moss-i2i-cel-sft 赛璐璐手绘动漫图生图 二次元 cel shading clean lineart lora batch image',
    metadata: { workflowId: 'moss-i2i-cel-sft', enabled: true, inputKinds: ['text', 'image'] },
  },
  {
    id: 'workflow:i2v-cinematic-motion',
    sourceType: 'workflow',
    sourceId: 'i2v-cinematic-motion',
    pack: null,
    title: '电影感图生视频运镜 (i2v-cinematic-motion)',
    content: '工作流：电影感图生视频。输入单张参考图生成 5 秒平滑推拉镜头动态视频。',
    searchText: 'i2v-cinematic-motion 电影感图生视频运镜 动态 视频 i2v video motion image',
    metadata: { workflowId: 'i2v-cinematic-motion', enabled: true, inputKinds: ['image', 'text'] },
  },
  {
    id: 'workflow:audio-bgm-gen',
    sourceType: 'workflow',
    sourceId: 'audio-bgm-gen',
    pack: null,
    title: '背景配乐与语音合成 (audio-bgm-gen)',
    content: '工作流：音频驱动节奏与配音生成，支持输入参考音频片段做风格迁移。',
    searchText: 'audio-bgm-gen 背景配乐 语音合成 音频 音乐 audio tts music',
    metadata: { workflowId: 'audio-bgm-gen', enabled: true, inputKinds: ['audio', 'text'] },
  },
  {
    id: 'material_entry:personal:char_silver_rose',
    sourceType: 'material_entry',
    sourceId: 'personal:char_silver_rose',
    pack: 'personal',
    title: '白发红瞳少女·露西亚 (Silver Hair Lucia)',
    content: '素材：白发红瞳少女。提示词：1girl, solo, long silver hair, crimson red eyes, anime portrait, clean lineart。',
    searchText: '白发红瞳少女 露西亚 银发 红瞳 1girl solo silver hair white hair red eyes anime personal',
    metadata: { ref: 'personal:char_silver_rose', packId: 'personal', role: 'character' },
  },
  {
    id: 'material_entry:atlas:costume_qipao_gold',
    sourceType: 'material_entry',
    sourceId: 'atlas:costume_qipao_gold',
    pack: 'atlas',
    title: '金丝刺绣改良旗袍 (Gold Embroidered Qipao)',
    content: '素材：金丝刺绣改良旗袍。传统中式立领盘扣、暗金刺绣与丝绸光泽，适合国风古风角色穿搭。',
    searchText: '金丝刺绣改良旗袍 旗袍 汉服 国风 古风 qipao cheongsam chinese dress atlas',
    metadata: { ref: 'atlas:costume_qipao_gold', packId: 'atlas', role: 'costume' },
  },
  {
    id: 'material_entry:atlas:style_watercolor_dream',
    sourceType: 'material_entry',
    sourceId: 'atlas:style_watercolor_dream',
    pack: 'atlas',
    title: '透明水彩湿画法 (Transparent Watercolor)',
    content: '素材：透明水彩湿画法。柔和晕染边缘、纸张肌理与清透留白，适合插画绘本。',
    searchText: '透明水彩湿画法 水彩 插画 watercolor soft wash paper texture atlas',
    metadata: { ref: 'atlas:style_watercolor_dream', packId: 'atlas', role: 'style' },
  },
  {
    id: 'material_entry:atlas:style_gothic_maid',
    sourceType: 'material_entry',
    sourceId: 'atlas:style_gothic_maid',
    pack: 'atlas',
    title: '哥特蕾丝女仆装 (Gothic Lace Maid)',
    content: '素材：哥特蕾丝女仆装。黑白荷叶边围裙、蝴蝶结发饰与古典洋装剪裁。',
    searchText: '哥特蕾丝女仆装 女仆 哥特 洛丽塔 maid gothic lolita lace frills atlas',
    metadata: { ref: 'atlas:style_gothic_maid', packId: 'atlas', role: 'costume' },
  },
  {
    id: 'material_entry:atlas:scene_mecha_hangar',
    sourceType: 'material_entry',
    sourceId: 'atlas:scene_mecha_hangar',
    pack: 'atlas',
    title: '轨道机甲整备格纳库 (Orbital Mecha Hangar)',
    content: '素材：科幻太空机甲整备格纳库，巨大金属骨架、警示灯与蒸汽管道。',
    searchText: '轨道机甲整备格纳库 机甲 科幻 太空 飞船 mecha sci-fi hangar spaceship atlas',
    metadata: { ref: 'atlas:scene_mecha_hangar', packId: 'atlas', role: 'scene' },
  },
  {
    id: 'material_collection:personal:col_sunset_rimlight',
    sourceType: 'material_collection',
    sourceId: 'personal:col_sunset_rimlight',
    pack: 'personal',
    title: '黄金时刻逆光光影套装',
    content: '素材组合卡：黄金时刻逆光光影套装。包含夕阳轮廓光、丁达尔体积光与暖色氛围配色。',
    searchText: '黄金时刻逆光光影套装 夕阳 逆光 光影 丁达尔 golden hour sunset rim light backlighting personal',
    metadata: { ref: 'collection:personal:col_sunset_rimlight', packId: 'personal' },
  },
  {
    id: 'asset_recipe:asset-cyber-rain-01',
    sourceType: 'asset_recipe',
    sourceId: 'asset-cyber-rain-01',
    pack: null,
    title: '雨夜霓虹日式小巷星标配方',
    content: '成图配方 [已星标]：工作流 cyber-night-t2i，正向词：rainy neon cyberpunk alley, wet reflection, cinematic lighting。',
    searchText: '雨夜霓虹日式小巷星标配方 cyber-night-t2i rainy neon cyberpunk alley starred favorite 星标',
    metadata: { assetId: 'asset-cyber-rain-01', workflowId: 'cyber-night-t2i', favorite: true },
  },
  {
    id: 'asset_recipe:asset-silver-cel-02',
    sourceType: 'asset_recipe',
    sourceId: 'asset-silver-cel-02',
    pack: null,
    title: '白发红瞳赛璐璐星标成图',
    content: '成图配方 [已星标]：工作流 moss-i2i-cel-sft，正向词：1girl, silver hair, red eyes, cel shading, clean lineart。',
    searchText: '白发红瞳赛璐璐星标成图 moss-i2i-cel-sft 1girl silver hair red eyes cel shading lineart starred 星标',
    metadata: { assetId: 'asset-silver-cel-02', workflowId: 'moss-i2i-cel-sft', favorite: true },
  },
  {
    id: 'asset_recipe:asset-batch-lora-03',
    sourceType: 'asset_recipe',
    sourceId: 'asset-batch-lora-03',
    pack: null,
    title: '多图 LoRA 强度网格测试记录',
    content: '成图配方：工作流 moss-i2i-cel-sft，使用 batch 参数网格测试 LoRA 0.4/0.6/0.8 对比。',
    searchText: '多图 LoRA 强度网格测试记录 moss-i2i-cel-sft batch lora grid 批量 多图',
    metadata: { assetId: 'asset-batch-lora-03', workflowId: 'moss-i2i-cel-sft', favorite: false },
  },
]

const QUERIES: BenchmarkQuery[] = [
  { label: '01 CN semantic cyberpunk workflow', req: { query: '适合画赛博朋克雨夜街景的工作流', sources: ['workflow'] }, expectedIds: ['workflow:cyber-night-t2i'] },
  { label: '02 CN semantic silver hair recipe', req: { query: '银发红瞳二次元角色配方' }, expectedIds: ['asset_recipe:asset-silver-cel-02', 'material_entry:personal:char_silver_rose'] },
  { label: '03 Short 2-char CJK 精修', req: { query: '精修' }, expectedIds: ['workflow:portrait-retouch-i2i'] },
  { label: '04 Short 2-char CJK 白发', req: { query: '白发' }, expectedIds: ['material_entry:personal:char_silver_rose', 'asset_recipe:asset-silver-cel-02'] },
  { label: '05 Short 2-char CJK 旗袍', req: { query: '旗袍' }, expectedIds: ['material_entry:atlas:costume_qipao_gold'] },
  { label: '06 EN Danbooru cel shading', req: { query: 'cel shading lineart' }, expectedIds: ['workflow:moss-i2i-cel-sft', 'asset_recipe:asset-silver-cel-02'] },
  { label: '07 Mixed CN+EN upscale', req: { query: '图生图 upscale 放大', sources: ['workflow'] }, expectedIds: ['workflow:upscale-4x-tile'] },
  { label: '08 Mixed CN+EN batch LoRA', req: { query: 'batch 多图 LoRA' }, expectedIds: ['asset_recipe:asset-batch-lora-03', 'workflow:moss-i2i-cel-sft'] },
  { label: '09 Filter inputKind=image', req: { query: '人物修复重绘', sources: ['workflow'], inputKind: 'image' }, expectedIds: ['workflow:portrait-retouch-i2i'] },
  { label: '10 Filter inputKind=audio', req: { query: '音乐配音', sources: ['workflow'], inputKind: 'audio' }, expectedIds: ['workflow:audio-bgm-gen'] },
  { label: '11 Filter starredOnly cyber', req: { query: '霓虹雨夜', sources: ['asset_recipe'], starredOnly: true }, expectedIds: ['asset_recipe:asset-cyber-rain-01'] },
  { label: '12 Filter pack=atlas watercolor', req: { query: '透明水彩插画', pack: 'atlas' }, expectedIds: ['material_entry:atlas:style_watercolor_dream'] },
  { label: '13 Filter pack=personal collection', req: { query: '夕阳逆光氛围', pack: 'personal' }, expectedIds: ['material_collection:personal:col_sunset_rimlight'] },
  { label: '14 Video motion workflow', req: { query: '图生视频推拉运镜', sources: ['workflow'] }, expectedIds: ['workflow:i2v-cinematic-motion'] },
  { label: '15 Gothic maid costume', req: { query: '哥特女仆洋装' }, expectedIds: ['material_entry:atlas:style_gothic_maid'] },
  { label: '16 Sci-fi mecha hangar', req: { query: '科幻太空机甲场景' }, expectedIds: ['material_entry:atlas:scene_mecha_hangar'] },
  { label: '17 EN watercolor soft wash', req: { query: 'watercolor paper texture' }, expectedIds: ['material_entry:atlas:style_watercolor_dream'] },
  { label: '18 EN qipao cheongsam', req: { query: 'qipao cheongsam' }, expectedIds: ['material_entry:atlas:costume_qipao_gold'] },
  { label: '19 EN mecha sci-fi', req: { query: 'mecha spaceship hangar' }, expectedIds: ['material_entry:atlas:scene_mecha_hangar'] },
  { label: '20 EN gothic lolita maid', req: { query: 'gothic lolita maid' }, expectedIds: ['material_entry:atlas:style_gothic_maid'] },
  { label: '21 EN golden hour rim light', req: { query: 'golden hour rim light' }, expectedIds: ['material_collection:personal:col_sunset_rimlight'] },
  { label: '22 EN rainy neon alley', req: { query: 'rainy neon cyberpunk alley' }, expectedIds: ['asset_recipe:asset-cyber-rain-01', 'workflow:cyber-night-t2i'] },
  { label: '23 CN 4x超分', req: { query: '高清细节放大不爆显存' }, expectedIds: ['workflow:upscale-4x-tile'] },
  { label: '24 CN 古风国风穿搭', req: { query: '中式古风盘扣刺绣' }, expectedIds: ['material_entry:atlas:costume_qipao_gold'] },
  { label: '25 CN 丁达尔体积光', req: { query: '丁达尔光影暖色逆光' }, expectedIds: ['material_collection:personal:col_sunset_rimlight'] },
  { label: '26 CN 低重绘面部保真', req: { query: '皮肤精修低重绘保真' }, expectedIds: ['workflow:portrait-retouch-i2i'] },
  { label: '27 CN 动态5秒视频', req: { query: '参考图生成动态视频' }, expectedIds: ['workflow:i2v-cinematic-motion'] },
  { label: '28 CN 音频风格迁移', req: { query: '参考音频背景配乐' }, expectedIds: ['workflow:audio-bgm-gen'] },
  { label: '29 Exact workflowId lookup', req: { query: 'moss-i2i-cel-sft' }, expectedIds: ['workflow:moss-i2i-cel-sft', 'asset_recipe:asset-silver-cel-02'] },
  { label: '30 Starred anime portrait', req: { query: '二次元银发星标', sources: ['asset_recipe'], starredOnly: true }, expectedIds: ['asset_recipe:asset-silver-cel-02'] },
]

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)
  return sorted[idx]!
}

async function main(): Promise<void> {
  const useMock = process.argv.includes('--mock')
  const client = new PGlite({ extensions: { vector, pg_trgm } })
  await client.waitReady
  await client.exec('CREATE EXTENSION IF NOT EXISTS vector;')
  await client.exec('CREATE EXTENSION IF NOT EXISTS pg_trgm;')
  await client.exec(`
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
    CREATE TABLE app_settings (
      key text PRIMARY KEY,
      value jsonb NOT NULL,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
  `)
  await ensureRagExtensionDdl(s => client.exec(s), { pgvector: true, pgTrgm: true })

  const db = drizzle(client, { schema }) as unknown as AtelierDb
  const dbMeta: DatabaseMeta = {
    driver: 'pglite',
    pgvector: true,
    pgTrgm: true,
    close: () => client.close(),
  }

  const settings = new SettingsService(db, dbMeta)
  const embeddingService = new EmbeddingService(settings)
  const provider: EmbeddingProvider = useMock
    ? createSemanticMockProvider()
    : new LocalOnnxEmbedder(process.env.ATELIER_EMBEDDING_MODEL?.trim() || 'Xenova/bge-base-zh-v1.5', 'q8')
  embeddingService.setOverrideProvider(provider)

  const searchService = new RagSearchService(db, dbMeta, embeddingService)

  const texts = FIXTURES.map(f => `${f.title}\n${f.content}`)
  const embedded = await embeddingService.embedDocuments(texts)
  if (!embedded) throw new Error('Embedding provider returned null')

  for (let i = 0; i < FIXTURES.length; i++) {
    const f = FIXTURES[i]!
    const vecLit = formatPgVectorLiteral(embedded.vectors[i]!)
    await db.insert(schema.ragChunks).values({
      id: f.id,
      sourceType: f.sourceType,
      sourceId: f.sourceId,
      pack: f.pack,
      title: f.title,
      content: f.content,
      searchText: f.searchText,
      metadata: f.metadata,
      contentHash: `eval-${i}`,
      embeddingModel: embedded.modelTag,
      updatedAt: new Date(),
    })
    await db.execute(sql`UPDATE rag_chunks SET embedding = ${vecLit}::vector WHERE id = ${f.id}`)
  }

  const modes: RagSearchMode[] = ['lexical', 'vector', 'hybrid']
  const rows: Array<{ mode: string; recall5: string; mrr: string; p95Ms: string }> = []

  for (const mode of modes) {
    let hitAt5 = 0
    let mrrSum = 0
    const latencies: number[] = []

    for (const q of QUERIES) {
      const t0 = performance.now()
      const res = await searchService.search({ ...q.req, mode, limit: 5 })
      latencies.push(performance.now() - t0)

      const rankIdx = res.hits.findIndex(h => q.expectedIds.includes(h.id))
      if (rankIdx >= 0) {
        hitAt5 += 1
        mrrSum += 1 / (rankIdx + 1)
      }
    }

    rows.push({
      mode,
      recall5: `${((hitAt5 / QUERIES.length) * 100).toFixed(1)}% (${hitAt5}/${QUERIES.length})`,
      mrr: (mrrSum / QUERIES.length).toFixed(4),
      p95Ms: `${percentile(latencies, 95).toFixed(2)} ms`,
    })
  }

  console.log(`\nComfy Atelier RAG Offline Eval (${QUERIES.length} queries, provider=${provider.modelTag})`)
  console.table(rows)

  await provider.dispose?.()
  await client.close()
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
