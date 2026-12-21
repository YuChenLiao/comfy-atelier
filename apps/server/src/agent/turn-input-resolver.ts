import sharp from 'sharp'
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
import { readFileHeadBytes } from '../vision/vlm-critique-helpers.js'
import { detectImageType } from '../workbench/image-upload.js'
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

  const resolvedRegionEdits: RegionEditPart[] = []
  if (input.regionEdits && input.regionEdits.length > 0) {
    for (const edit of input.regionEdits) {
      const annUpload = deps.workbench.resolveUpload(edit.annotatedUploadId)
      if (!annUpload || !annUpload.mime.startsWith('image/') || !deps.workbench.isAuthorizedPath(annUpload.path)) {
        return { ok: false, code: 'invalid_region_edit', message: '区域标注预览图上传凭证无效、非图片或已过期，请重新提交。' }
      }
      try {
        const annMeta = await sharp(annUpload.path, { failOn: 'error', limitInputPixels: 100_000_000 }).metadata()
        if ((annMeta.width ?? 0) <= 0 || (annMeta.height ?? 0) <= 0) {
          return { ok: false, code: 'invalid_region_edit', message: '区域标注预览图尺寸无效，请重新提交。' }
        }
      } catch {
        return { ok: false, code: 'invalid_region_edit', message: '区域标注预览图损坏或无法解码，请重新提交。' }
      }

      let maskPath: string | undefined
      let maskWidth = 0
      let maskHeight = 0
      if (edit.maskUploadId) {
        const maskUpload = deps.workbench.resolveUpload(edit.maskUploadId)
        if (!maskUpload || !maskUpload.mime.startsWith('image/') || !deps.workbench.isAuthorizedPath(maskUpload.path)) {
          return { ok: false, code: 'invalid_region_edit', message: '重绘蒙版上传凭证无效、非图片或已过期，请重新提交。' }
        }
        try {
          const maskMeta = await sharp(maskUpload.path, { failOn: 'error', limitInputPixels: 100_000_000 }).metadata()
          const maskSwapped = typeof maskMeta.orientation === 'number' && maskMeta.orientation >= 5 && maskMeta.orientation <= 8
          maskWidth = (maskSwapped ? maskMeta.height : maskMeta.width) ?? 0
          maskHeight = (maskSwapped ? maskMeta.width : maskMeta.height) ?? 0
        } catch {
          return { ok: false, code: 'invalid_region_edit', message: '重绘蒙版图像损坏或无法解码，请重新绘制。' }
        }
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
        const runStatus = await deps.workbench.getRunStatus(edit.basePromptId)
        const idx = edit.baseArtifactIndex ?? 0
        if (!runStatus?.artifacts || idx < 0 || idx >= runStatus.artifacts.length) {
          return { ok: false, code: 'invalid_region_edit', message: `任务 ${edit.basePromptId} 的第 ${idx + 1} 张产物不存在或已越界。` }
        }
        const artifact = runStatus.artifacts[idx]!
        let matchedActiveImageAsset = false
        if (deps.assets) {
          const allForPrompt = typeof deps.assets.listAllByPromptId === 'function'
            ? await deps.assets.listAllByPromptId(edit.basePromptId)
            : await deps.assets.listByPromptId(edit.basePromptId)
          const matched = allForPrompt.find(a => a.filePath === artifact.path)
          if (matched?.trashedAt) {
            return { ok: false, code: 'invalid_region_edit', message: '该产物已移入回收站，无法作为局部重绘底图。' }
          }
          if (matched && matched.kind !== 'image') {
            return { ok: false, code: 'invalid_region_edit', message: '仅支持对图像产物进行局部重绘。' }
          }
          if (matched) {
            assetId = matched.id
            matchedActiveImageAsset = true
          }
        }
        if (!deps.workbench.isAuthorizedPath(artifact.path)) {
          return { ok: false, code: 'invalid_region_edit', message: '底图路径未通过授权校验。' }
        }
        if (!matchedActiveImageAsset) {
          const head = readFileHeadBytes(artifact.path, 64)
          if (!head || !detectImageType(head)) {
            return { ok: false, code: 'invalid_region_edit', message: '该任务产物不是受支持的图像文件。' }
          }
        }
        basePath = artifact.path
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

      let width = 0
      let height = 0
      try {
        const meta = await sharp(basePath, { failOn: 'error', limitInputPixels: 100_000_000 }).metadata()
        const swapped = typeof meta.orientation === 'number' && meta.orientation >= 5 && meta.orientation <= 8
        width = (swapped ? meta.height : meta.width) ?? 0
        height = (swapped ? meta.width : meta.height) ?? 0
      } catch {
        return { ok: false, code: 'invalid_region_edit', message: '局部重绘底图无法解码。' }
      }
      if (width <= 0 || height <= 0) {
        return { ok: false, code: 'invalid_region_edit', message: '无法读取局部重绘底图尺寸。' }
      }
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

  const parts: MessagePart[] = []
  if (input.text.trim() !== '') parts.push({ type: 'text', text: input.text.trim() })
  for (const img of resolvedImages) parts.push(img)
  for (const asset of resolvedAssets) parts.push(asset)
  for (const mat of resolvedMaterials) parts.push(mat)
  for (const re of resolvedRegionEdits) parts.push(re)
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
