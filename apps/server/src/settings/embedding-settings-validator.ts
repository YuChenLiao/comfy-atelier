import { BadRequestException } from '@nestjs/common'
import type {
  EmbeddingOnnxDtype,
  EmbeddingProviderKind,
  UpdateEmbeddingSettingsRequest,
} from '@atelier/shared'
import { assertCredentialUrlBinding, normalizeBaseUrl } from '../llm-target.js'
import { EMBEDDING_DTYPES, EMBEDDING_PROVIDERS } from './settings-parsers.js'

export interface ValidatedEmbeddingPatch {
  provider?: EmbeddingProviderKind
  model?: string
  dtype?: EmbeddingOnnxDtype
  hfMirror?: string | null
  baseUrl?: string | null
  apiKey?: string | null
}

export function validateEmbeddingSettingsPatch(
  emb: UpdateEmbeddingSettingsRequest,
  current: { baseUrl: string; apiKey: string },
): ValidatedEmbeddingPatch {
  const clearingKey = emb.apiKey === null
  const hasNewKey = typeof emb.apiKey === 'string' && emb.apiKey.trim() !== ''
  let normalizedUrl: string | null | undefined

  if (emb.baseUrl === null) {
    normalizedUrl = null
  } else if (typeof emb.baseUrl === 'string' && emb.baseUrl.trim() !== '') {
    try {
      normalizedUrl = normalizeBaseUrl(emb.baseUrl)
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err))
    }
  }

  if (hasNewKey && typeof normalizedUrl !== 'string') {
    throw new BadRequestException('Embedding 保存 API Key 时必须同时提交 Base URL')
  }
  if (normalizedUrl === null && current.apiKey !== '' && !clearingKey) {
    throw new BadRequestException('Embedding 清空 Base URL 时必须同时清除 API Key')
  }
  if (typeof normalizedUrl === 'string') {
    let currentNormalized = ''
    try {
      currentNormalized = current.baseUrl ? normalizeBaseUrl(current.baseUrl) : ''
    } catch {
      currentNormalized = ''
    }
    try {
      assertCredentialUrlBinding({
        hasSavedKey: current.apiKey !== '',
        savedUrl: currentNormalized,
        nextUrl: normalizedUrl,
        providedKey: typeof emb.apiKey === 'string' ? emb.apiKey : undefined,
        allowEmptyKey: clearingKey,
        errorMessage: 'Embedding 更换 Base URL 时必须同时填写新的 API Key',
      })
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : String(err))
    }
  }

  let normalizedMirror: string | null | undefined
  if (emb.hfMirror === null) {
    normalizedMirror = null
  } else if (typeof emb.hfMirror === 'string') {
    const trimmed = emb.hfMirror.trim()
    if (trimmed !== '') {
      try {
        normalizedMirror = normalizeBaseUrl(trimmed)
      } catch (err) {
        throw new BadRequestException(err instanceof Error ? err.message : String(err))
      }
    } else {
      normalizedMirror = null
    }
  }

  return {
    ...(emb.provider && EMBEDDING_PROVIDERS.has(emb.provider) ? { provider: emb.provider } : {}),
    ...(typeof emb.model === 'string' ? { model: emb.model.trim() } : {}),
    ...(emb.dtype && EMBEDDING_DTYPES.has(emb.dtype) ? { dtype: emb.dtype } : {}),
    ...(normalizedMirror !== undefined ? { hfMirror: normalizedMirror } : {}),
    ...(normalizedUrl !== undefined ? { baseUrl: normalizedUrl } : {}),
    ...(clearingKey ? { apiKey: null } : hasNewKey ? { apiKey: emb.apiKey!.trim() } : {}),
  }
}
