import { PERSONAL_PACK_ID } from 'agent-comfyui-workbench-core/materials'
import type {
  AssetRefPart,
  ChatRequestInput,
  ImageRefPart,
  MaterialRefPart,
  MessageDto,
  MessagePart,
  RegionEditPart,
} from '@atelier/shared'
import type { AssetsService } from '../assets/assets.service.js'
import type { MaterialsService } from '../materials/materials.service.js'
import type { PromptsService } from '../prompts/prompts.service.js'
import { readOrientedImageDimensions } from '../vision/image-preprocessor.js'
import { resolveAuthorizedRunArtifactImage } from '../vision/vlm-critique-helpers.js'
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
    prompts?: PromptsService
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

  const resolvedRegionEdits: RegionEditPart[] = []
  if (input.regionEdits && input.regionEdits.length > 0) {
    for (const edit of input.regionEdits) {
      const annUpload = deps.workbench.resolveUpload(edit.annotatedUploadId)
      if (!annUpload || !annUpload.mime.startsWith('image/') || !deps.workbench.isAuthorizedPath(annUpload.path)) {
        return { ok: false, code: 'invalid_region_edit', message: '区域标注预览图上传凭证无效、非图片或已过期，请重新提交。' }
      }
      const annDim = await readOrientedImageDimensions(annUpload.path)
      if (!annDim) {
        return { ok: false, code: 'invalid_region_edit', message: '区域标注预览图损坏、尺寸无效或无法解码，请重新提交。' }
      }

      let maskPath: string | undefined
      let maskWidth = 0
      let maskHeight = 0
      if (edit.maskUploadId) {
        const maskUpload = deps.workbench.resolveUpload(edit.maskUploadId)
        if (!maskUpload || !maskUpload.mime.startsWith('image/') || !deps.workbench.isAuthorizedPath(maskUpload.path)) {
          return { ok: false, code: 'invalid_region_edit', message: '重绘蒙版上传凭证无效、非图片或已过期，请重新提交。' }
        }
        const maskDim = await readOrientedImageDimensions(maskUpload.path)
        if (!maskDim) {
          return { ok: false, code: 'invalid_region_edit', message: '重绘蒙版图像损坏或无法解码，请重新绘制。' }
        }
        maskWidth = maskDim.width
        maskHeight = maskDim.height
        maskPath = maskUpload.path
      }

      let basePath = ''
      let assetId: string | undefined
      let promptId: string | undefined

      if (edit.baseAssetId) {
        if (!deps.assets) {
          return { ok: false, code: 'invalid_region_edit', message: '当前服务未启用资产库模块，无法解析局部重绘底图。' }
        }
        try {
          const [item] = await deps.assets.resolveActiveByIds([edit.baseAssetId])
          if (!item || item.kind !== 'image') {
            return { ok: false, code: 'invalid_region_edit', message: '局部重绘底图必须是活跃的图像资产。' }
          }
          basePath = item.filePath
          assetId = item.id
          if (item.promptId) promptId = item.promptId
        } catch (err) {
          return { ok: false, code: 'invalid_region_edit', message: err instanceof Error ? err.message : '引用的底图资产无效' }
        }
      } else if (edit.basePromptId) {
        const resolved = await resolveAuthorizedRunArtifactImage(
          { workbench: deps.workbench, assets: deps.assets },
          { promptId: edit.basePromptId, artifactIndex: edit.baseArtifactIndex ?? 0, fallbackToFirstOnOob: false },
        )
        if (!resolved.ok) {
          return { ok: false, code: 'invalid_region_edit', message: resolved.message }
        }
        basePath = resolved.filePath
        if (resolved.assetId) assetId = resolved.assetId
        promptId = edit.basePromptId
      } else if (edit.baseUploadId) {
        const baseUpload = deps.workbench.resolveUpload(edit.baseUploadId)
        if (!baseUpload || !baseUpload.mime.startsWith('image/') || !deps.workbench.isAuthorizedPath(baseUpload.path)) {
          return { ok: false, code: 'invalid_region_edit', message: '底图上传凭证无效、非图片或已过期。' }
        }
        basePath = baseUpload.path
      } else {
        return { ok: false, code: 'invalid_region_edit', message: '局部重绘缺少合法底图定位符。' }
      }

      const baseDim = await readOrientedImageDimensions(basePath)
      if (!baseDim) {
        return { ok: false, code: 'invalid_region_edit', message: '局部重绘底图无法解码或尺寸无效。' }
      }
      const { width, height } = baseDim
      if (maskPath && (maskWidth !== width || maskHeight !== height)) {
        return { ok: false, code: 'invalid_region_edit', message: `重绘蒙版尺寸（${maskWidth}×${maskHeight}）与底图（${width}×${height}）不一致，请重新绘制。` }
      }

      resolvedRegionEdits.push({
        type: 'region_edit',
        basePath,
        ...(assetId ? { assetId } : {}),
        ...(promptId ? { promptId } : {}),
        ...(maskPath ? { maskPath } : {}),
        annotatedPath: annUpload.path,
        width,
        height,
        mode: edit.mode,
        maskCoverage: edit.maskCoverage,
        bboxes: edit.bboxes,
      })
    }
  }

  const resolvedSkills = deps.prompts && input.text.trim() !== ''
    ? await deps.prompts.resolveSlashSkills(input.text)
    : []

  const parts: MessagePart[] = []
  if (input.text.trim() !== '') parts.push({ type: 'text', text: input.text.trim() })
  for (const img of resolvedImages) parts.push(img)
  for (const asset of resolvedAssets) parts.push(asset)
  for (const mat of resolvedMaterials) parts.push(mat)
  for (const re of resolvedRegionEdits) parts.push(re)
  for (const sk of resolvedSkills) parts.push(sk)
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
