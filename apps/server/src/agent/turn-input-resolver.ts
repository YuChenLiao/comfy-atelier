import { PERSONAL_PACK_ID } from 'agent-comfyui-workbench-core/materials'
import type {
  AssetRefPart,
  ChatRequestInput,
  ImageRefPart,
  MaterialRefPart,
  MessageDto,
  MessagePart,
} from '@atelier/shared'
import type { AssetsService } from '../assets/assets.service.js'
import type { MaterialsService } from '../materials/materials.service.js'
import type { WorkbenchService } from '../workbench/workbench.service.js'

export interface ResolveTurnInputResult {
  ok: true
  parts: MessagePart[]
}

export interface ResolveTurnInputError {
  ok: false
  code: string
  message: string
}

export async function resolveTurnInputParts(
  input: ChatRequestInput,
  deps: {
    workbench: WorkbenchService
    assets?: AssetsService
    materials?: MaterialsService
  },
): Promise<ResolveTurnInputResult | ResolveTurnInputError> {
  const resolvedImages: ImageRefPart[] = []
  if (input.images !== undefined) {
    if (!Array.isArray(input.images)) {
      return { ok: false, code: 'invalid_upload', message: '参考图参数格式无效，请重新上传。' }
    }
    for (const image of input.images) {
      const uploadId = image && typeof image === 'object' ? (image as { uploadId?: unknown }).uploadId : undefined
      const upload = typeof uploadId === 'string' ? deps.workbench.resolveUpload(uploadId) : undefined
      if (!upload) {
        return { ok: false, code: 'invalid_upload', message: '参考图上传凭证无效或已过期，请重新上传。' }
      }
      resolvedImages.push({ type: 'image', path: upload.path, name: upload.name, mime: upload.mime })
    }
  }

  const resolvedAssets: AssetRefPart[] = []
  if (input.assetIds && input.assetIds.length > 0) {
    if (!deps.assets) {
      return { ok: false, code: 'invalid_asset_reference', message: '当前服务未启用资产库模块，无法解析资产引用。' }
    }
    try {
      const items = await deps.assets.resolveActiveByIds(input.assetIds)
      for (const item of items) {
        const summary = item.positivePrompt.replace(/\s+/g, ' ').trim()
        resolvedAssets.push({
          type: 'asset_ref',
          assetId: item.id,
          path: item.filePath,
          name: item.fileName,
          mime: item.mime,
          kind: item.kind,
          width: item.width,
          height: item.height,
          ...(item.workflowId ? { workflowId: item.workflowId } : {}),
          ...(item.seed ? { seed: item.seed } : {}),
          ...(summary ? { promptSummary: summary.slice(0, 80) } : {}),
        })
      }
    } catch (err) {
      return {
        ok: false,
        code: 'invalid_asset_reference',
        message: err instanceof Error ? err.message : '引用的资产无效或不可访问',
      }
    }
  }

  const resolvedMaterials: MaterialRefPart[] = []
  if (input.materialRefs && input.materialRefs.length > 0) {
    if (!deps.materials) {
      return { ok: false, code: 'invalid_material_reference', message: '当前服务未启用素材库模块，无法解析素材引用。' }
    }
    try {
      resolvedMaterials.push(...deps.materials.resolveRefsForChat(input.materialRefs))
    } catch (err) {
      return {
        ok: false,
        code: 'invalid_material_reference',
        message: err instanceof Error ? err.message : '引用的素材无效或不存在',
      }
    }
  }

  const parts: MessagePart[] = []
  if (input.text.trim() !== '') parts.push({ type: 'text', text: input.text.trim() })
  for (const img of resolvedImages) parts.push(img)
  for (const asset of resolvedAssets) parts.push(asset)
  for (const mat of resolvedMaterials) parts.push(mat)
  return { ok: true, parts }
}

export function prepareHistoryMaterialRefs(
  history: MessageDto[],
  materials?: MaterialsService,
  compactedMessageIds?: ReadonlySet<string>,
): {
  history: MessageDto[]
  resolvedMaterialImages: Map<string, { mimeType: string; data: string }>
} {
  const resolvedMaterialImages = new Map<string, { mimeType: string; data: string }>()
  if (!materials) return { history, resolvedMaterialImages }

  const sanitized = history.map(msg => {
    const skipInline = compactedMessageIds?.has(msg.id) === true
    return {
      ...msg,
      parts: msg.parts.map((part): MessagePart => {
        if (part.type !== 'material_ref') return part
        if (part.kind === 'entry' && part.packId === PERSONAL_PACK_ID) {
          const colonIdx = part.ref.indexOf(':')
          const entryId = colonIdx >= 0 ? part.ref.slice(colonIdx + 1) : part.ref
          if (!materials.hasPersonalEntry(entryId)) {
            return { type: 'text', text: '[引用素材已移除，已省略]' }
          }
          if (!skipInline && part.hasImage && !part.crop) {
            const key = `${part.ref}#${part.slot ?? ''}`
            if (!resolvedMaterialImages.has(key)) {
              const img = materials.resolveAuthorizedPersonalImage(part.ref, part.slot)
              if (img) resolvedMaterialImages.set(key, img)
            }
          }
        }
        return part
      }),
    }
  })

  return { history: sanitized, resolvedMaterialImages }
}
