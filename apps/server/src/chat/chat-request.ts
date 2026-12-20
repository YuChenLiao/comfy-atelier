import { BadRequestException } from '@nestjs/common'
import type { ChatRequestInput, LlmProviderId, ToolsetMode } from '@atelier/shared'

const ALLOWED_PROVIDERS = new Set<LlmProviderId>(['deepseek', 'gemini'])
const ALLOWED_TOOLSETS = new Set<ToolsetMode>(['lite', 'core', 'full'])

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

  if (text.trim() === '' && (!images || images.length === 0)) {
    throw new BadRequestException('消息内容不能为空，请填写 text 或上传参考图')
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
    ...(provider !== undefined ? { provider } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(toolset !== undefined ? { toolset } : {}),
    ...(clientTurnId !== undefined ? { clientTurnId } : {}),
  }
}
