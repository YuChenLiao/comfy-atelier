import fs from 'node:fs'
import type { ToolSpec } from 'agent-comfyui-workbench-core'
import type { MaterialRole } from 'agent-comfyui-workbench-core/materials'
import type { LlmProviderId } from '@atelier/shared'
import type { AssetsService } from '../assets/assets.service.js'
import type { MaterialsService } from '../materials/materials.service.js'
import type { RagSearchService } from '../rag/rag-search.service.js'
import type { VlmCritiqueService } from '../vision/vlm-critique.service.js'
import type { WorkbenchService } from '../workbench/workbench.service.js'
import { createCritiqueImageTool, CRITIQUE_IMAGE_TOOL_NAME } from './critique-tool.js'
import { createKnowledgeSearchTool, KNOWLEDGE_SEARCH_TOOL_NAME } from './rag-tool.js'

export const INSPECT_ASSET_TOOL_NAME = 'atelier_inspect_asset'
export const INSPECT_MATERIAL_TOOL_NAME = 'atelier_inspect_material'
export { CRITIQUE_IMAGE_TOOL_NAME, KNOWLEDGE_SEARCH_TOOL_NAME }

const MATERIAL_WRITE_ACTIONS = new Set(['create', 'update', 'upsert_collection', 'import_bundle'])

export function createAtelierNativeTools(opts: {
  assets?: AssetsService
  materials?: MaterialsService
  ragSearch?: RagSearchService
  vision?: VlmCritiqueService
  preferredVisionTarget?: { provider: LlmProviderId; model: string }
  allowMaterialize?: boolean
}): ToolSpec[] {
  const out: ToolSpec[] = []
  const { assets, materials, ragSearch, vision, preferredVisionTarget, allowMaterialize = true } = opts

  if (assets) {
    out.push({
      name: INSPECT_ASSET_TOOL_NAME,
      description:
        '查询用户在对话中引用的画室资产完整参数（完整正向/负向提示词、全部变量 vars、工作流 ID、底模、种子、尺寸、LoRA 与授权本地路径）。'
        + '当消息中出现 `[引用资产 assetId=...]` 且需要复刻、微调提示词或查看完整参数时调用此工具。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['assetId'],
        properties: {
          assetId: {
            type: 'string',
            description: '引用资产的 UUID（来自消息中的 assetId 字段）',
          },
        },
      },
      execute: async args => {
        const assetId = typeof args.assetId === 'string' ? args.assetId.trim() : ''
        if (!assetId) {
          return { ok: false, code: 'invalid_asset_id', message: '请提供有效的 assetId（UUID）' }
        }
        try {
          return await assets.inspectAsset(assetId)
        } catch (err) {
          return {
            ok: false,
            code: 'asset_not_found',
            message: err instanceof Error ? err.message : String(err),
          }
        }
      },
    })
  }

  if (materials) {
    out.push({
      name: INSPECT_MATERIAL_TOOL_NAME,
      description:
        '查询用户在对话中引用的画室素材完整详情（完整正/负提示词、英文术语、设计要点、分类标签、可用槽位或组合卡全部成员）。'
        + '当消息出现 `[引用素材 ref=...]` 且需要复刻、参考提示词或需要将素材参考图落盘给工作流图槽时调用此工具。',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['ref'],
        properties: {
          ref: {
            type: 'string',
            description: '素材引用（如 personal:mat_xxx、atlas:XG002 或组合卡引用）',
          },
          kind: {
            type: 'string',
            enum: ['entry', 'collection'],
            description: '引用类型：entry（单条素材，默认）或 collection（组合卡）',
          },
          slot: {
            type: 'string',
            description: '可选槽位名称（多视角素材指定某个视角）',
          },
          materialize: {
            type: 'boolean',
            description: '是否将该素材参考图落盘到本地授权目录并返回 localPath（仅单图/多视角素材可用；图鉴拼图板不支持）',
          },
        },
      },
      execute: async args => {
        const ref = typeof args.ref === 'string' ? args.ref.trim() : ''
        if (!ref) {
          return { ok: false, code: 'invalid_material_ref', message: '请提供有效的素材 ref' }
        }
        const kind = args.kind === 'collection' ? 'collection' : args.kind === 'entry' ? 'entry' : undefined
        const slot = typeof args.slot === 'string' && args.slot.trim() ? args.slot.trim() : undefined
        const materialize = args.materialize === true
        try {
          return await materials.inspectMaterial({
            ref,
            ...(kind ? { kind } : {}),
            ...(slot ? { slot } : {}),
            materialize,
            allowMaterialize,
          })
        } catch (err) {
          return {
            ok: false,
            code: 'material_not_found',
            message: err instanceof Error ? err.message : String(err),
          }
        }
      },
    })
  }

  if (ragSearch) {
    out.push(createKnowledgeSearchTool(ragSearch))
  }

  if (vision) {
    out.push(createCritiqueImageTool(vision, preferredVisionTarget))
  }

  return out
}

/**
 * Wraps @cwb/core's `comfyui_material` tool so its 4 write actions delegate
 * asynchronously to Atelier's PG-backed MaterialsService instead of the severed
 * legacy file-based personalStore, preserving P0 path authorization checks.
 */
export function wrapCoreMaterialTool(
  tool: ToolSpec,
  materials: MaterialsService | undefined,
  workbench: WorkbenchService,
): ToolSpec {
  if (!materials || tool.name !== 'comfyui_material') return tool
  return {
    ...tool,
    execute: async (args, exec) => {
      const action = typeof args.action === 'string' ? args.action.trim() : ''
      if (!MATERIAL_WRITE_ACTIONS.has(action)) {
        return tool.execute(args, exec)
      }

      try {
        if (action === 'create') {
          const images: Array<{ slot: string; label: string; buffer: Buffer }> = []
          const rawPath = typeof args.fromAssetPath === 'string'
            ? args.fromAssetPath.trim()
            : typeof args.filePath === 'string'
              ? args.filePath.trim()
              : ''
          if (rawPath) {
            if (!workbench.isAuthorizedPath(rawPath) || !fs.existsSync(rawPath)) {
              return { ok: false, code: 'forbidden_path', message: '指定的图片路径未通过授权校验或文件不存在' }
            }
            images.push({
              slot: typeof args.slot === 'string' && args.slot.trim() ? args.slot.trim() : 'default',
              label: typeof args.label === 'string' && args.label.trim() ? args.label.trim() : '参考图',
              buffer: fs.readFileSync(rawPath),
            })
          }
          const created = await materials.createPersonalEntry({
            ...(typeof args.id === 'string' ? { id: args.id } : {}),
            ...(typeof args.role === 'string' ? { role: args.role as MaterialRole } : {}),
            name: typeof args.name === 'string' ? args.name : '',
            ...(typeof args.en === 'string' ? { en: args.en } : {}),
            ...(typeof args.subtitle === 'string' ? { subtitle: args.subtitle } : {}),
            ...(typeof args.description === 'string' ? { description: args.description } : {}),
            ...(Array.isArray(args.taxonomy) ? { taxonomy: args.taxonomy as string[] } : {}),
            ...(Array.isArray(args.tags) ? { tags: args.tags as string[] } : {}),
            ...(typeof args.prompt === 'string' ? { prompt: args.prompt } : {}),
            ...(typeof args.negativePrompt === 'string' ? { negativePrompt: args.negativePrompt } : {}),
            ...(typeof args.adult === 'boolean' ? { adult: args.adult } : {}),
            ...(images.length > 0 ? { images } : {}),
          })
          return { ok: true, ...created }
        }

        if (action === 'update') {
          const rawId = typeof args.id === 'string' ? args.id.trim() : ''
          const id = rawId.startsWith('personal:') ? rawId.slice('personal:'.length) : rawId
          const updated = await materials.updatePersonalEntry(id, {
            ...(typeof args.role === 'string' ? { role: args.role as MaterialRole } : {}),
            ...(typeof args.name === 'string' ? { name: args.name } : {}),
            ...(typeof args.en === 'string' ? { en: args.en } : {}),
            ...(typeof args.subtitle === 'string' ? { subtitle: args.subtitle } : {}),
            ...(typeof args.description === 'string' ? { description: args.description } : {}),
            ...(Array.isArray(args.taxonomy) ? { taxonomy: args.taxonomy as string[] } : {}),
            ...(Array.isArray(args.tags) ? { tags: args.tags as string[] } : {}),
            ...(typeof args.prompt === 'string' ? { prompt: args.prompt } : {}),
            ...(typeof args.negativePrompt === 'string' ? { negativePrompt: args.negativePrompt } : {}),
            ...(typeof args.adult === 'boolean' ? { adult: args.adult } : {}),
            ...(Array.isArray(args.removeSlots) ? { removeSlots: args.removeSlots as string[] } : {}),
          })
          return { ok: true, entry: updated }
        }

        if (action === 'upsert_collection') {
          const col = await materials.upsertPersonalCollection({
            ...(typeof args.id === 'string' ? { id: args.id } : {}),
            name: typeof args.name === 'string' ? args.name : '',
            ...(typeof args.description === 'string' ? { description: args.description } : {}),
            ...(typeof args.palette === 'string' ? { palette: args.palette } : {}),
            ...(Array.isArray(args.refs) ? { refs: args.refs as string[] } : {}),
            ...(typeof args.prompt === 'string' ? { prompt: args.prompt } : {}),
          })
          return { ok: true, collection: col }
        }

        if (action === 'import_bundle') {
          const bundlePath = typeof args.bundlePath === 'string'
            ? args.bundlePath.trim()
            : typeof args.path === 'string'
              ? args.path.trim()
              : ''
          if (!bundlePath || !workbench.isAuthorizedPath(bundlePath) || !fs.existsSync(bundlePath)) {
            return { ok: false, code: 'forbidden_path', message: '导入素材包路径未通过授权校验或文件不存在' }
          }
          const mode = args.mode === 'rename' ? 'rename' : 'merge'
          const summary = await materials.importPersonalBundle(fs.readFileSync(bundlePath), mode)
          return { ok: true, ...summary }
        }

        return { ok: false, message: `不支持的写入动作：${action}` }
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) }
      }
    },
  }
}
