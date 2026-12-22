import { BadRequestException } from '@nestjs/common'
import type { ChatRequestInput, LlmProviderId, LlmThinkingLevel, NormalizedBBox, RegionEditInput, RegionEditMode } from '@atelier/shared'
import { UUID_RE } from '../http-security.js'
import { ALLOWED_THINKING_LEVELS } from '../llm/llm-thinking.js'

const ALLOWED_PROVIDERS = new Set<LlmProviderId>(['deepseek', 'gemini'])
const ALLOWED_REGION_MODES = new Set<RegionEditMode>(['inpaint', 'annotate', 'both'])
const FORBIDDEN_PATH_KEYS = ['path', 'basePath', 'maskPath', 'annotatedPath'] as const
const MATERIAL_REF_RE = /^[a-z0-9][a-z0-9_-]{0,48}:[^\r\n\\/]{1,128}$/i
const MATERIAL_SLOT_RE = /^[^\r\n\\/]{1,64}$/
const MAX_ASSET_IDS = 8
const MAX_MATERIAL_REFS = 8
const MAX_REGION_EDITS = 4
const MAX_REGION_BBOXES = 16

function parseRegionEdits(rawVal: unknown): RegionEditInput[] {
  if (!Array.isArray(rawVal)) {
    throw new BadRequestException('字段 regionEdits 必须是数组')
  }
  if (rawVal.length > MAX_REGION_EDITS) {
    throw new BadRequestException(`单次最多附加 ${MAX_REGION_EDITS} 处局部重绘区域`)
  }
  const out: RegionEditInput[] = []
  for (let i = 0; i < rawVal.length; i += 1) {
    const item = rawVal[i]
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      throw new BadRequestException(`字段 regionEdits[${i}] 必须是对象`)
    }
    const rec = item as Record<string, unknown>
    for (const badKey of FORBIDDEN_PATH_KEYS) {
      if (badKey in rec) {
        throw new BadRequestException(`字段 regionEdits[${i}] 不允许直接传入本地路径字段 ${badKey}`)
      }
    }

    const baseAssetId = typeof rec.baseAssetId === 'string' && rec.baseAssetId.trim() !== '' ? rec.baseAssetId.trim() : undefined
    const basePromptId = typeof rec.basePromptId === 'string' && rec.basePromptId.trim() !== '' ? rec.basePromptId.trim() : undefined
    const baseUploadId = typeof rec.baseUploadId === 'string' && rec.baseUploadId.trim() !== '' ? rec.baseUploadId.trim() : undefined
    const locatorCount = Number(Boolean(baseAssetId)) + Number(Boolean(basePromptId)) + Number(Boolean(baseUploadId))
    if (locatorCount !== 1) {
      throw new BadRequestException(`字段 regionEdits[${i}] 必须且仅能指定 baseAssetId、basePromptId 或 baseUploadId 之一`)
    }
    if (baseAssetId && !UUID_RE.test(baseAssetId)) {
      throw new BadRequestException(`字段 regionEdits[${i}].baseAssetId 必须是合法 UUID`)
    }
    if ((basePromptId && basePromptId.length > 128) || (baseUploadId && baseUploadId.length > 128)) {
      throw new BadRequestException(`字段 regionEdits[${i}] 底图标识长度超限`)
    }

    let baseArtifactIndex: number | undefined
    if (rec.baseArtifactIndex !== undefined) {
      if (typeof rec.baseArtifactIndex !== 'number' || !Number.isInteger(rec.baseArtifactIndex) || rec.baseArtifactIndex < 0 || rec.baseArtifactIndex > 100) {
        throw new BadRequestException(`字段 regionEdits[${i}].baseArtifactIndex 必须是 0..100 的整数`)
      }
      baseArtifactIndex = rec.baseArtifactIndex
    }

    if (typeof rec.mode !== 'string' || !ALLOWED_REGION_MODES.has(rec.mode as RegionEditMode)) {
      throw new BadRequestException(`字段 regionEdits[${i}].mode 无效`)
    }
    const mode = rec.mode as RegionEditMode

    if (typeof rec.annotatedUploadId !== 'string' || rec.annotatedUploadId.trim() === '' || rec.annotatedUploadId.length > 128) {
      throw new BadRequestException(`字段 regionEdits[${i}].annotatedUploadId 必须是非空上传凭证`)
    }
    const annotatedUploadId = rec.annotatedUploadId.trim()

    let maskUploadId: string | undefined
    if (rec.maskUploadId !== undefined) {
      if (typeof rec.maskUploadId !== 'string' || rec.maskUploadId.trim() === '' || rec.maskUploadId.length > 128) {
        throw new BadRequestException(`字段 regionEdits[${i}].maskUploadId 格式无效`)
      }
      maskUploadId = rec.maskUploadId.trim()
    }
    if ((mode === 'inpaint' || mode === 'both') && !maskUploadId) {
      throw new BadRequestException(`字段 regionEdits[${i}] 在 ${mode} 模式下必须提供 maskUploadId`)
    }

    if (typeof rec.maskCoverage !== 'number' || !Number.isFinite(rec.maskCoverage) || rec.maskCoverage < 0 || rec.maskCoverage > 1) {
      throw new BadRequestException(`字段 regionEdits[${i}].maskCoverage 必须是 0..1 的有限数字`)
    }

    if (!Array.isArray(rec.bboxes) || rec.bboxes.length > MAX_REGION_BBOXES) {
      throw new BadRequestException(`字段 regionEdits[${i}].bboxes 必须是长度不超过 ${MAX_REGION_BBOXES} 的数组`)
    }
    const bboxes: NormalizedBBox[] = []
    for (let j = 0; j < rec.bboxes.length; j += 1) {
      const b = rec.bboxes[j]
      if (!b || typeof b !== 'object' || Array.isArray(b)) {
        throw new BadRequestException(`字段 regionEdits[${i}].bboxes[${j}] 必须是对象`)
      }
      const br = b as Record<string, unknown>
      const { x, y, w, h } = br
      if (
        typeof x !== 'number' || !Number.isFinite(x) || x < 0 || x >= 1
        || typeof y !== 'number' || !Number.isFinite(y) || y < 0 || y >= 1
        || typeof w !== 'number' || !Number.isFinite(w) || w <= 0 || w > 1
        || typeof h !== 'number' || !Number.isFinite(h) || h <= 0 || h > 1
        || x + w > 1.001
        || y + h > 1.001
      ) {
        throw new BadRequestException(`字段 regionEdits[${i}].bboxes[${j}] 坐标无效`)
      }
      const clampedW = Math.min(w, 1 - x)
      const clampedH = Math.min(h, 1 - y)
      let note: string | undefined
      if (br.note !== undefined) {
        if (typeof br.note !== 'string') {
          throw new BadRequestException(`字段 regionEdits[${i}].bboxes[${j}].note 必须是字符串`)
        }
        const cleanNote = br.note.replace(/[\r\n\x00-\x1f]+/g, ' ').trim().slice(0, 200)
        if (cleanNote !== '') note = cleanNote
      }
      bboxes.push({ x, y, w: clampedW, h: clampedH, ...(note ? { note } : {}) })
    }
    if ((mode === 'annotate' || mode === 'both') && bboxes.length === 0) {
      throw new BadRequestException(`字段 regionEdits[${i}] 在 ${mode} 模式下至少需要 1 个标注框`)
    }

    out.push({
      ...(baseAssetId ? { baseAssetId } : {}),
      ...(basePromptId ? { basePromptId } : {}),
      ...(baseArtifactIndex !== undefined ? { baseArtifactIndex } : {}),
      ...(baseUploadId ? { baseUploadId } : {}),
      ...(maskUploadId ? { maskUploadId } : {}),
      annotatedUploadId,
      mode,
      maskCoverage: rec.maskCoverage,
      bboxes,
    })
  }
  return out
}

export function parseChatRequest(value: unknown): ChatRequestInput {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new BadRequestException('请求体必须是 JSON 对象')
  }

  const raw = value as Record<string, unknown>

  if (raw.text !== undefined && typeof raw.text !== 'string') {
    throw new BadRequestException('字段 text 必须是字符串')
  }
  const text = typeof raw.text === 'string' ? raw.text : ''

  let images: Array<{ uploadId: string }> | undefined
  if (raw.images !== undefined) {
    if (!Array.isArray(raw.images)) {
      throw new BadRequestException('字段 images 必须是数组')
    }
    images = []
    for (let i = 0; i < raw.images.length; i += 1) {
      const item = raw.images[i]
      if (item === null || typeof item !== 'object' || Array.isArray(item)) {
        throw new BadRequestException(`字段 images[${i}] 必须是包含 uploadId 的对象`)
      }
      const record = item as Record<string, unknown>
      if ('path' in record) {
        throw new BadRequestException(`字段 images[${i}] 不允许直接传入本地路径，请先上传获取 uploadId`)
      }
      if (typeof record.uploadId !== 'string' || record.uploadId.trim() === '') {
        throw new BadRequestException(`字段 images[${i}].uploadId 必须是非空字符串`)
      }
      images.push({ uploadId: record.uploadId.trim() })
    }
  }

  let assetIds: string[] | undefined
  if (raw.assetIds !== undefined) {
    if (!Array.isArray(raw.assetIds)) {
      throw new BadRequestException('字段 assetIds 必须是数组')
    }
    if (raw.assetIds.length > MAX_ASSET_IDS) {
      throw new BadRequestException(`单次最多引用 ${MAX_ASSET_IDS} 个资产`)
    }
    const seen = new Set<string>()
    assetIds = []
    for (let i = 0; i < raw.assetIds.length; i += 1) {
      const id = raw.assetIds[i]
      if (typeof id !== 'string' || !UUID_RE.test(id.trim())) {
        throw new BadRequestException(`字段 assetIds[${i}] 必须是合法 UUID`)
      }
      const clean = id.trim()
      if (!seen.has(clean)) {
        seen.add(clean)
        assetIds.push(clean)
      }
    }
  }

  let materialRefs: Array<{ ref: string; kind?: 'entry' | 'collection'; slot?: string }> | undefined
  if (raw.materialRefs !== undefined) {
    if (!Array.isArray(raw.materialRefs)) {
      throw new BadRequestException('字段 materialRefs 必须是数组')
    }
    if (raw.materialRefs.length > MAX_MATERIAL_REFS) {
      throw new BadRequestException(`单次最多引用 ${MAX_MATERIAL_REFS} 个素材`)
    }
    const seen = new Set<string>()
    materialRefs = []
    for (let i = 0; i < raw.materialRefs.length; i += 1) {
      const item = raw.materialRefs[i]
      if (item === null || typeof item !== 'object' || Array.isArray(item)) {
        throw new BadRequestException(`字段 materialRefs[${i}] 必须是对象`)
      }
      const rec = item as Record<string, unknown>
      if ('path' in rec) {
        throw new BadRequestException(`字段 materialRefs[${i}] 不允许传入本地路径`)
      }
      const refVal = typeof rec.ref === 'string' ? rec.ref.trim() : ''
      if (!MATERIAL_REF_RE.test(refVal) || refVal.includes('..')) {
        throw new BadRequestException(`字段 materialRefs[${i}].ref 格式无效`)
      }
      let kind: 'entry' | 'collection' = 'entry'
      if (rec.kind !== undefined) {
        if (rec.kind !== 'entry' && rec.kind !== 'collection') {
          throw new BadRequestException(`字段 materialRefs[${i}].kind 仅支持 entry 或 collection`)
        }
        kind = rec.kind
      }
      let slot: string | undefined
      if (rec.slot !== undefined && rec.slot !== '') {
        if (typeof rec.slot !== 'string' || !MATERIAL_SLOT_RE.test(rec.slot.trim()) || rec.slot.includes('..')) {
          throw new BadRequestException(`字段 materialRefs[${i}].slot 格式无效`)
        }
        slot = rec.slot.trim()
      }
      const dedupeKey = `${kind}:${refVal}:${slot ?? ''}`
      if (!seen.has(dedupeKey)) {
        seen.add(dedupeKey)
        materialRefs.push({ ref: refVal, kind, ...(slot ? { slot } : {}) })
      }
    }
  }

  const regionEdits = raw.regionEdits !== undefined ? parseRegionEdits(raw.regionEdits) : undefined

  if (
    text.trim() === ''
    && (!images || images.length === 0)
    && (!assetIds || assetIds.length === 0)
    && (!materialRefs || materialRefs.length === 0)
    && (!regionEdits || regionEdits.length === 0)
  ) {
    throw new BadRequestException('消息内容不能为空，请填写 text、上传附件或引用资产/素材')
  }

  let provider: LlmProviderId | undefined
  if (raw.provider !== undefined) {
    if (typeof raw.provider !== 'string' || !ALLOWED_PROVIDERS.has(raw.provider as LlmProviderId)) {
      throw new BadRequestException('字段 provider 无效，仅支持 deepseek 或 gemini')
    }
    provider = raw.provider as LlmProviderId
  }

  let model: string | undefined
  if (raw.model !== undefined) {
    if (typeof raw.model !== 'string') {
      throw new BadRequestException('字段 model 必须是字符串')
    }
    const trimmed = raw.model.trim()
    if (trimmed !== '') model = trimmed
  }

  let thinkingLevel: LlmThinkingLevel | undefined
  if (raw.thinkingLevel !== undefined) {
    if (typeof raw.thinkingLevel !== 'string' || !ALLOWED_THINKING_LEVELS.has(raw.thinkingLevel as LlmThinkingLevel)) {
      throw new BadRequestException('字段 thinkingLevel 无效，仅支持 auto/off/low/medium/high/max')
    }
    thinkingLevel = raw.thinkingLevel as LlmThinkingLevel
  }

  let clientTurnId: string | undefined
  if (raw.clientTurnId !== undefined) {
    if (typeof raw.clientTurnId !== 'string') {
      throw new BadRequestException('字段 clientTurnId 必须是字符串')
    }
    const trimmed = raw.clientTurnId.trim()
    if (trimmed.length > 128) {
      throw new BadRequestException('字段 clientTurnId 长度不能超过 128')
    }
    if (trimmed !== '') clientTurnId = trimmed
  }

  return {
    text,
    ...(images !== undefined ? { images } : {}),
    ...(assetIds !== undefined && assetIds.length > 0 ? { assetIds } : {}),
    ...(materialRefs !== undefined && materialRefs.length > 0 ? { materialRefs } : {}),
    ...(regionEdits !== undefined && regionEdits.length > 0 ? { regionEdits } : {}),
    ...(provider !== undefined ? { provider } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
    ...(clientTurnId !== undefined ? { clientTurnId } : {}),
  }
}
