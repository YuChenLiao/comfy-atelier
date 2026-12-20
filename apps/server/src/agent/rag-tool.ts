import type { ToolSpec } from 'agent-comfyui-workbench-core'
import type { RagSourceType } from '@atelier/shared'
import type { RagSearchService } from '../rag/rag-search.service.js'

export const KNOWLEDGE_SEARCH_TOOL_NAME = 'atelier_knowledge_search'

const VALID_SOURCES = new Set<RagSourceType>([
  'workflow',
  'material_entry',
  'material_collection',
  'asset_recipe',
])

export function createKnowledgeSearchTool(ragSearch: RagSearchService): ToolSpec {
  return {
    name: KNOWLEDGE_SEARCH_TOOL_NAME,
    description:
      '跨画室知识库混合检索（语义向量 + 词法 RRF 融合）：一次性检索本地工作流（按能力/槽位/预设/Skill）、个人与内置素材库（角色/画风/服饰/姿态/组合卡）以及历史成图配方（提示词/底模/星标资产）。'
      + '当需要按自然语言找合适工作流、复盘过往配方、或跨包查风格/角色素材时优先调用。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: {
          type: 'string',
          description: '自然语言或中英混合检索词（如「适合画雨夜赛博朋克街景的工作流」「银发红瞳配方」「精修」）',
        },
        sources: {
          type: 'array',
          items: {
            type: 'string',
            enum: ['workflow', 'material_entry', 'material_collection', 'asset_recipe'],
          },
          description: '可选：限定检索的知识来源类型',
        },
        inputKind: {
          type: 'string',
          description: '可选：仅匹配支持特定输入槽位类型的工作流（如 image、audio、text）',
        },
        pack: {
          type: 'string',
          description: '可选：限定素材包 ID（如 personal、atlas）',
        },
        starredOnly: {
          type: 'boolean',
          description: '可选：仅匹配星标收藏的成图配方',
        },
        imageAssetId: {
          type: 'string',
          description: '可选：基于已授权画室资产 UUID 进行以图搜配方/相似风格检索',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 15,
          description: '返回条数上限（默认 6，最多 15）',
        },
      },
    },
    execute: async args => {
      const query = typeof args.query === 'string' ? args.query.trim() : ''
      const imageAssetId = typeof args.imageAssetId === 'string' ? args.imageAssetId.trim() : ''
      if (!query && !imageAssetId) {
        return { ok: false, code: 'invalid_query', message: '请提供 query 或 imageAssetId' }
      }
      const sources = Array.isArray(args.sources)
        ? args.sources.filter((s): s is RagSourceType => typeof s === 'string' && VALID_SOURCES.has(s as RagSourceType))
        : undefined
      const rawLimit = typeof args.limit === 'number' && Number.isFinite(args.limit) ? args.limit : 6
      const limit = Math.max(1, Math.min(15, Math.floor(rawLimit)))

      try {
        const res = await ragSearch.search({
          query,
          ...(sources && sources.length > 0 ? { sources } : {}),
          ...(typeof args.inputKind === 'string' && args.inputKind.trim() ? { inputKind: args.inputKind.trim() } : {}),
          ...(typeof args.pack === 'string' && args.pack.trim() ? { pack: args.pack.trim() } : {}),
          ...(args.starredOnly === true ? { starredOnly: true } : {}),
          ...(imageAssetId ? { imageAssetId } : {}),
          limit,
        })

        return {
          ok: true,
          modeUsed: res.modeUsed,
          tookMs: res.tookMs,
          ...(res.degradedReason ? { degradedReason: res.degradedReason } : {}),
          hits: res.hits.map(h => ({
            sourceType: h.sourceType,
            sourceId: h.sourceId,
            ...(h.pack ? { pack: h.pack } : {}),
            title: h.title,
            score: h.score,
            matchedBy: h.matchedBy,
            snippet: h.snippet,
            metadata: h.metadata,
          })),
        }
      } catch (err) {
        return {
          ok: false,
          code: 'rag_search_failed',
          message: err instanceof Error ? err.message : String(err),
        }
      }
    },
  }
}
