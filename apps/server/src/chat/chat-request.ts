import { BadRequestException } from '@nestjs/common'
import type { ChatRequestInput, LlmProviderId, ToolsetMode } from '@atelier/shared'

const ALLOWED_PROVIDERS = new Set<LlmProviderId>(['deepseek', 'gemini'])
const ALLOWED_TOOLSETS = new Set<ToolsetMode>(['lite', 'core', 'full'])
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MATERIAL_REF_RE = /^[a-z0-9][a-z0-9_-]{0,48}:[^\r\n\\/]{1,128}$/i
const MATERIAL_SLOT_RE = /^[^\r\n\\/]{1,64}$/
const MAX_ASSET_IDS = 8
const MAX_MATERIAL_REFS = 8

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

  if (
    text.trim() === ''
    && (!images || images.length === 0)
    && (!assetIds || assetIds.length === 0)
    && (!materialRefs || materialRefs.length === 0)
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

  let toolset: ToolsetMode | undefined
  if (raw.toolset !== undefined) {
    if (typeof raw.toolset !== 'string' || !ALLOWED_TOOLSETS.has(raw.toolset as ToolsetMode)) {
      throw new BadRequestException('字段 toolset 无效，仅支持 lite、core 或 full')
    }
    toolset = raw.toolset as ToolsetMode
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
    ...(provider !== undefined ? { provider } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(toolset !== undefined ? { toolset } : {}),
    ...(clientTurnId !== undefined ? { clientTurnId } : {}),
  }
}
