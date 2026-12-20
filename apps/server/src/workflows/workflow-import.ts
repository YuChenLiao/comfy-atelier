import {
  BadRequestException,
  ConflictException,
  PayloadTooLargeException,
} from '@nestjs/common'
import { availableModels, missingModels, suggestModels } from 'agent-comfyui-workbench-core/comfy'
import type { ObjectInfo } from 'agent-comfyui-workbench-core/comfy'
import { readPngTextChunksFromBuffer } from 'agent-comfyui-workbench-core/media'
import {
  commitWorkflowBundle,
  detectFormat,
  importWorkflowValue,
  parseWorkflowBundle,
  previewWorkflowBundle,
  WorkflowBundleFormatError,
  WorkflowBundleTooLargeError,
  WorkflowExistsError,
  WorkflowFormatError,
} from 'agent-comfyui-workbench-core/workflow'
import type { WorkflowBundlePreviewDto, WorkflowImportResultDto } from '@atelier/shared'

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function isPngMagic(buffer: Buffer): boolean {
  return buffer.length >= 8 && buffer.subarray(0, 8).equals(PNG_MAGIC)
}

function parseBoolFlag(raw: unknown): boolean {
  return raw === true || raw === 'true' || raw === '1'
}

function sanitizeModelMap(raw: unknown): Record<string, string> | undefined {
  let obj: unknown = raw
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return undefined
    try {
      obj = JSON.parse(trimmed)
    } catch {
      throw new BadRequestException('modelMap 不是合法 JSON')
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined
  const out: Record<string, string> = Object.create(null) as Record<string, string>
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(k)) continue
    if (typeof v === 'string') out[k] = v
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function rethrowImportError(error: unknown): never {
  if (error instanceof WorkflowExistsError) {
    throw new ConflictException({
      ok: false,
      error: 'already-exists',
      workflowId: error.id,
      message: error.message,
    })
  }
  if (error instanceof WorkflowFormatError) {
    throw new BadRequestException({ ok: false, error: 'bad-workflow', message: error.message })
  }
  throw new BadRequestException(error instanceof Error ? error.message : String(error))
}

async function safeObjectInfo(
  loader: () => Promise<Record<string, unknown> | undefined>,
): Promise<Record<string, unknown> | undefined> {
  try {
    const info = await loader()
    return info && typeof info === 'object' && !Array.isArray(info) ? info : undefined
  } catch {
    return undefined
  }
}

export async function importWorkflowFromJsonOrPng(opts: {
  workflowsDir: string
  loadObjectInfo: () => Promise<Record<string, unknown> | undefined>
  file?: { buffer: Buffer; originalname?: string; mimetype?: string }
  body?: Record<string, unknown>
}): Promise<WorkflowImportResultDto> {
  const { workflowsDir, loadObjectInfo, file, body } = opts
  const rawName = typeof body?.name === 'string' && body.name.trim() !== ''
    ? body.name.trim()
    : (file?.originalname ? file.originalname.replace(/\.(png|json)$/i, '').trim() : '')
  const nameHint = rawName || `workflow-${Date.now().toString(36)}`
  const overwrite = parseBoolFlag(body?.overwrite)

  const looksLikePng = Boolean(
    file && (isPngMagic(file.buffer) || file.mimetype === 'image/png' || /\.png$/i.test(file.originalname ?? '')),
  )

  if (file && looksLikePng) {
    if (!isPngMagic(file.buffer)) {
      throw new BadRequestException('文件内容不是合法的 PNG 图片')
    }
    const png = readPngTextChunksFromBuffer(file.buffer)
    if (!png) {
      throw new BadRequestException('无法解析 PNG 文本块')
    }
    const apiChunk = png.chunks.find(c => c.keyword === 'prompt')
    const uiChunk = png.chunks.find(c => c.keyword === 'workflow')
    if (!apiChunk && !uiChunk) {
      throw new BadRequestException('这张 PNG 里没有 ComfyUI 工作流（缺少 prompt / workflow 文本块）')
    }

    const candidates: Array<{ source: 'png-api' | 'png-ui'; value: unknown }> = []
    if (apiChunk) {
      try {
        const parsed: unknown = JSON.parse(apiChunk.value)
        if (detectFormat(parsed) === 'api') candidates.push({ source: 'png-api', value: parsed })
      } catch {
        // try uiChunk fallback
      }
    }
    if (uiChunk) {
      try {
        candidates.push({ source: 'png-ui', value: JSON.parse(uiChunk.value) })
      } catch {
        // ignore invalid chunk
      }
    }
    if (candidates.length === 0) {
      throw new BadRequestException('PNG 中的工作流文本块无法解析为合法 JSON')
    }

    let lastError: unknown
    for (const candidate of candidates) {
      const objectInfo = candidate.source === 'png-ui' ? await safeObjectInfo(loadObjectInfo) : undefined
      try {
        const result = importWorkflowValue(workflowsDir, candidate.value, nameHint, {
          overwrite,
          ...(objectInfo ? { objectInfo } : {}),
        })
        return {
          workflowId: result.id,
          replaced: result.replaced,
          source: candidate.source,
          ...(result.conversionNotes.length > 0 ? { conversionNotes: result.conversionNotes } : {}),
        }
      } catch (err) {
        if (err instanceof WorkflowExistsError) rethrowImportError(err)
        lastError = err
      }
    }
    rethrowImportError(lastError)
  }

  let parsedWorkflow: unknown
  if (file) {
    try {
      parsedWorkflow = JSON.parse(file.buffer.toString('utf8'))
    } catch (err) {
      throw new BadRequestException(`工作流 JSON 解析失败：${err instanceof Error ? err.message : String(err)}`)
    }
  } else if (typeof body?.workflowJson === 'string' && body.workflowJson.trim() !== '') {
    try {
      parsedWorkflow = JSON.parse(body.workflowJson)
    } catch (err) {
      throw new BadRequestException(`工作流 JSON 解析失败：${err instanceof Error ? err.message : String(err)}`)
    }
  } else if (body && 'workflow' in body && body.workflow !== undefined && body.workflow !== null) {
    parsedWorkflow = body.workflow
  } else {
    throw new BadRequestException('请提供工作流 JSON 文件、PNG 图片或 workflow 字段')
  }

  const objectInfo = detectFormat(parsedWorkflow) === 'ui' ? await safeObjectInfo(loadObjectInfo) : undefined
  try {
    const result = importWorkflowValue(workflowsDir, parsedWorkflow, nameHint, {
      overwrite,
      ...(objectInfo ? { objectInfo } : {}),
    })
    return {
      workflowId: result.id,
      replaced: result.replaced,
      ...(result.conversionNotes.length > 0 ? { conversionNotes: result.conversionNotes } : {}),
    }
  } catch (err) {
    rethrowImportError(err)
  }
}

export async function previewOrCommitWorkflowBundle(opts: {
  workflowsDir: string
  loadObjectInfo: () => Promise<Record<string, unknown> | undefined>
  buffer: Buffer
  preview?: unknown
  workflowId?: string
  overwrite?: unknown
  modelMap?: unknown
}): Promise<WorkflowBundlePreviewDto | WorkflowImportResultDto> {
  const { workflowsDir, loadObjectInfo, buffer } = opts
  const modelMap = sanitizeModelMap(opts.modelMap)
  const preview = parseBoolFlag(opts.preview)
  const overwrite = parseBoolFlag(opts.overwrite)
  const workflowId = typeof opts.workflowId === 'string' && opts.workflowId.trim() !== ''
    ? opts.workflowId.trim()
    : undefined

  let parsed
  try {
    parsed = parseWorkflowBundle(buffer)
  } catch (err) {
    if (err instanceof WorkflowBundleTooLargeError) {
      throw new PayloadTooLargeException(err.message)
    }
    throw new BadRequestException(err instanceof Error ? err.message : String(err))
  }

  if (preview) {
    const rawInfo = await safeObjectInfo(loadObjectInfo)
    const info = rawInfo as ObjectInfo | undefined
    const knownNodes = info ? new Set(Object.keys(info)) : null
    const available = info ? availableModels(info) : null
    const report = previewWorkflowBundle(parsed, {
      knownNodes,
      availableModels: available,
      missingModels,
      suggestModels,
    })
    return report as unknown as WorkflowBundlePreviewDto
  }

  try {
    const result = commitWorkflowBundle(workflowsDir, parsed, {
      ...(workflowId ? { workflowId } : {}),
      overwrite,
      ...(modelMap ? { modelMap } : {}),
    })
    return {
      workflowId: result.id,
      replaced: result.replaced,
      replacedModels: result.replacedModels,
      redactedCount: parsed.manifest.redactedCount,
    }
  } catch (err) {
    if (err instanceof WorkflowExistsError) rethrowImportError(err)
    if (err instanceof WorkflowBundleFormatError) {
      throw new BadRequestException({ ok: false, error: err.code, message: err.message })
    }
    throw new BadRequestException(err instanceof Error ? err.message : String(err))
  }
}
