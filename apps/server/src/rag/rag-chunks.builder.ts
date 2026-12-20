import crypto from 'node:crypto'
import { Inject, Injectable } from '@nestjs/common'
import { isNull } from 'drizzle-orm'
import { listEntries, normalizedPresets } from 'agent-comfyui-workbench-core/workflow'
import type { MaterialCollection, MaterialEntry } from 'agent-comfyui-workbench-core/materials'
import type { RagSourceType } from '@atelier/shared'
import { DRIZZLE } from '../database/database.module.js'
import type { AtelierDb } from '../database/database.module.js'
import { assets, materialCollections, materialEntries } from '../database/schema.js'
import { WorkbenchService } from '../workbench/workbench.service.js'

export interface RagChunkInput {
  id: string
  sourceType: RagSourceType
  sourceId: string
  pack: string | null
  title: string
  content: string
  searchText: string
  metadata: Record<string, unknown>
  contentHash: string
  tier: 'personal' | 'builtin'
}

export interface MaterialRegistryLike {
  listPacks: () => Array<{ id: string; name?: string }>
  getPack: (packId: string) => {
    manifest?: { id: string; name?: string }
    search: (opts: { offset?: number; limit?: number; includeAdult?: boolean }) => {
      items: MaterialEntry[]
      total: number
    }
    collections?: (query?: string) => MaterialCollection[]
  } | undefined
}

export function makeChunkId(sourceType: RagSourceType, sourceId: string): string {
  return `${sourceType}:${sourceId}`
}

export function hashChunk(parts: unknown[]): string {
  return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

function cleanText(parts: Array<string | null | undefined>): string {
  return parts
    .map(p => (typeof p === 'string' ? p.trim() : ''))
    .filter(p => p.length > 0)
    .join('\n')
}

function buildSearchText(parts: Array<string | null | undefined>): string {
  return parts
    .map(p => (typeof p === 'string' ? p.trim() : ''))
    .filter(p => p.length > 0)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function makeMaterialEntryChunk(
  packId: string,
  packName: string,
  entry: MaterialEntry,
  tier: 'personal' | 'builtin',
): RagChunkInput {
  const sourceId = `${packId}:${entry.id}`
  const title = entry.en ? `${entry.name} (${entry.en})` : entry.name
  const taxonomy = Array.isArray(entry.taxonomy) ? entry.taxonomy : []
  const tags = Array.isArray(entry.tags) ? entry.tags : []
  const content = cleanText([
    `素材：${title}`,
    entry.subtitle ? `副标题：${entry.subtitle}` : '',
    `角色/分类：${entry.role} · ${taxonomy.join(' / ')}`,
    entry.description ? `说明：${entry.description}` : '',
    entry.prompt ? `提示词：${entry.prompt}` : '',
    entry.negativePrompt ? `负面词：${entry.negativePrompt}` : '',
    tags.length > 0 ? `标签：${tags.join(', ')}` : '',
  ])
  const searchText = buildSearchText([
    entry.name,
    entry.en,
    entry.subtitle,
    entry.role,
    packId,
    packName,
    taxonomy.join(' '),
    tags.join(' '),
    entry.description,
    entry.prompt,
  ])
  const metadata: Record<string, unknown> = {
    ref: sourceId,
    packId,
    packName,
    role: entry.role,
    taxonomy,
    tags: tags.slice(0, 20),
    adult: Boolean(entry.adult),
    tier,
  }
  const contentHash = hashChunk(['material_entry', sourceId, packId, title, content, searchText, metadata])
  return {
    id: makeChunkId('material_entry', sourceId),
    sourceType: 'material_entry',
    sourceId,
    pack: packId,
    title,
    content,
    searchText,
    metadata,
    contentHash,
    tier,
  }
}

function makeMaterialCollectionChunk(
  packId: string,
  packName: string,
  col: MaterialCollection,
  tier: 'personal' | 'builtin',
): RagChunkInput {
  const sourceId = `${packId}:${col.id}`
  const refs = Array.isArray(col.refs) ? col.refs : []
  const content = cleanText([
    `素材组合卡：${col.name}`,
    col.description ? `说明：${col.description}` : '',
    col.palette ? `配色/风格：${col.palette}` : '',
    col.prompt ? `组合提示词：${col.prompt}` : '',
    refs.length > 0 ? `包含成员：${refs.slice(0, 12).join(', ')}` : '',
  ])
  const searchText = buildSearchText([
    col.name,
    packId,
    packName,
    col.description,
    col.palette,
    col.prompt,
    refs.join(' '),
  ])
  const metadata: Record<string, unknown> = {
    ref: `collection:${sourceId}`,
    packId,
    packName,
    palette: col.palette ?? undefined,
    memberCount: refs.length,
    tier,
  }
  const contentHash = hashChunk(['material_collection', sourceId, packId, col.name, content, searchText, metadata])
  return {
    id: makeChunkId('material_collection', sourceId),
    sourceType: 'material_collection',
    sourceId,
    pack: packId,
    title: col.name,
    content,
    searchText,
    metadata,
    contentHash,
    tier,
  }
}

/**
 * 专门绕过 MaterialRegistry.search/listCollections 的 MAX_LIMIT=100 硬截断：
 * 1) 对每个内置包 provider.search({ offset, limit: 100 }) 分页拉满全量条目；
 * 2) 直接调用 provider.collections?.('') 拉取未截断的全量组合卡。
 */
export function collectBuiltinPackChunks(registry: MaterialRegistryLike | undefined): RagChunkInput[] {
  if (!registry) return []
  const out: RagChunkInput[] = []
  const packs = registry.listPacks()
  for (const pack of packs) {
    if (pack.id === 'personal') continue
    const provider = registry.getPack(pack.id)
    if (!provider) continue
    const packName = pack.name || provider.manifest?.name || pack.id

    let offset = 0
    const pageSize = 100
    while (true) {
      const res = provider.search({ offset, limit: pageSize, includeAdult: true })
      const items = Array.isArray(res?.items) ? res.items : []
      for (const entry of items) {
        out.push(makeMaterialEntryChunk(pack.id, packName, entry, 'builtin'))
      }
      offset += items.length
      if (items.length === 0 || offset >= (res?.total ?? 0)) break
    }

    const cols = typeof provider.collections === 'function' ? provider.collections('') : []
    if (Array.isArray(cols)) {
      for (const col of cols) {
        out.push(makeMaterialCollectionChunk(pack.id, packName, col, 'builtin'))
      }
    }
  }
  return out
}

@Injectable()
export class RagChunksBuilder {
  constructor(
    @Inject(DRIZZLE) private readonly db: AtelierDb,
    @Inject(WorkbenchService) private readonly workbench: WorkbenchService,
  ) {}

  buildWorkflowChunks(): RagChunkInput[] {
    const dir = this.workbench.runtime?.workflowsDir
    if (!dir) return []
    const { entries } = listEntries(dir)
    const chunks: RagChunkInput[] = []
    for (const entry of entries) {
      const surface = entry.surface
      const presets = Object.keys(normalizedPresets(entry.meta?.presets))
      const inputKinds = [...new Set(surface.inputs.map(s => s.type))]
      const outputKinds = [...new Set(surface.outputs.map(o => o.kind))]
      const models = surface.models.map(m => m.name).filter(Boolean)
      const slotHints = surface.inputs.map(s => [s.name, s.label, s.hint].filter(Boolean).join(' ')).join(' ')
      const skillSummary = entry.skill?.summary ?? ''
      const skillSnippet = entry.skill?.content ? entry.skill.content.slice(0, 600) : ''

      const title = surface.title ? `${surface.title} (${surface.workflowId})` : surface.workflowId
      const content = cleanText([
        `工作流：${title}`,
        surface.description ? `说明：${surface.description}` : '',
        `状态：${surface.enabled ? '已启用' : '已禁用'}`,
        inputKinds.length > 0 ? `输入槽位类型：${inputKinds.join(', ')}` : '',
        outputKinds.length > 0 ? `输出类型：${outputKinds.join(', ')}` : '',
        models.length > 0 ? `模型：${models.join(', ')}` : '',
        presets.length > 0 ? `预设：${presets.join(', ')}` : '',
        skillSummary ? `使用要点：${skillSummary}` : '',
        skillSnippet ? `Skill 摘要：${skillSnippet}` : '',
      ])
      const searchText = buildSearchText([
        surface.workflowId,
        surface.title,
        surface.description,
        inputKinds.join(' '),
        outputKinds.join(' '),
        models.join(' '),
        presets.join(' '),
        slotHints,
        skillSummary,
        skillSnippet,
      ])
      const metadata: Record<string, unknown> = {
        workflowId: surface.workflowId,
        enabled: surface.enabled,
        inputKinds,
        outputKinds,
        presets,
        models: models.slice(0, 8),
        hasSkill: Boolean(entry.skill),
        tier: 'personal',
      }
      const contentHash = hashChunk(['workflow', surface.workflowId, null, title, content, searchText, metadata])
      chunks.push({
        id: makeChunkId('workflow', surface.workflowId),
        sourceType: 'workflow',
        sourceId: surface.workflowId,
        pack: null,
        title,
        content,
        searchText,
        metadata,
        contentHash,
        tier: 'personal',
      })
    }
    return chunks
  }

  async buildPersonalMaterialChunks(): Promise<RagChunkInput[]> {
    const [entries, collections] = await Promise.all([
      this.db.select().from(materialEntries),
      this.db.select().from(materialCollections),
    ])
    const chunks: RagChunkInput[] = []
    for (const row of entries) {
      const entry: MaterialEntry = {
        id: row.id,
        role: row.role,
        name: row.name,
        ...(row.en ? { en: row.en } : {}),
        ...(row.subtitle ? { subtitle: row.subtitle } : {}),
        ...(row.description ? { description: row.description } : {}),
        taxonomy: row.taxonomy ?? [],
        tags: row.tags ?? [],
        ...(row.prompt ? { prompt: row.prompt } : {}),
        ...(row.negativePrompt ? { negativePrompt: row.negativePrompt } : {}),
        adult: row.adult,
        media: [],
      }
      chunks.push(makeMaterialEntryChunk('personal', '个人素材库', entry, 'personal'))
    }
    for (const row of collections) {
      const col: MaterialCollection = {
        id: row.id,
        name: row.name,
        ...(row.description ? { description: row.description } : {}),
        ...(row.palette ? { palette: row.palette } : {}),
        refs: row.refs ?? [],
        ...(row.prompt ? { prompt: row.prompt } : {}),
      }
      chunks.push(makeMaterialCollectionChunk('personal', '个人素材库', col, 'personal'))
    }
    return chunks
  }

  buildBuiltinMaterialChunks(): RagChunkInput[] {
    const registry = this.workbench.runtime?.materialRegistry as unknown as MaterialRegistryLike | undefined
    return collectBuiltinPackChunks(registry)
  }

  async buildAssetRecipeChunks(): Promise<RagChunkInput[]> {
    const rows = await this.db
      .select()
      .from(assets)
      .where(isNull(assets.trashedAt))

    const chunks: RagChunkInput[] = []
    for (const row of rows) {
      const hasUsefulMeta = row.favorite
        || row.positivePrompt.trim() !== ''
        || row.workflowId.trim() !== ''
        || row.checkpoint.trim() !== ''
      if (!hasUsefulMeta) continue

      const title = row.positivePrompt.trim()
        ? row.positivePrompt.trim().slice(0, 64)
        : row.fileName
      const dims = row.width && row.height ? `${row.width}x${row.height}` : ''
      const content = cleanText([
        `成图配方：${row.fileName}${row.favorite ? ' [已星标]' : ''}`,
        row.workflowId ? `工作流：${row.workflowId}` : '',
        row.checkpoint ? `底模：${row.checkpoint}` : '',
        dims ? `尺寸：${dims}` : '',
        row.seed ? `Seed：${row.seed}` : '',
        row.positivePrompt ? `正向提示词：${row.positivePrompt}` : '',
        row.negativePrompt ? `负向提示词：${row.negativePrompt}` : '',
      ])
      const searchText = buildSearchText([
        row.fileName,
        row.workflowId,
        row.checkpoint,
        row.positivePrompt,
        row.negativePrompt,
        row.seed,
        row.favorite ? 'starred favorite 星标 收藏' : '',
      ])
      const metadata: Record<string, unknown> = {
        assetId: row.id,
        fileName: row.fileName,
        workflowId: row.workflowId,
        checkpoint: row.checkpoint,
        favorite: row.favorite,
        kind: row.kind,
        width: row.width,
        height: row.height,
        seed: row.seed,
        tier: 'personal',
      }
      const contentHash = hashChunk(['asset_recipe', row.id, null, title, content, searchText, metadata])
      chunks.push({
        id: makeChunkId('asset_recipe', row.id),
        sourceType: 'asset_recipe',
        sourceId: row.id,
        pack: null,
        title,
        content,
        searchText,
        metadata,
        contentHash,
        tier: 'personal',
      })
    }
    return chunks
  }
}
