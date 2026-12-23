import { BadRequestException, Inject, Injectable } from '@nestjs/common'
import type { OnModuleInit } from '@nestjs/common'
import type {
  AgentPermissionSettings,
  ApprovalMode,
  AutoCompactMode,
  EmbeddingOnnxDtype,
  EmbeddingProviderKind,
  EmbeddingPublicSettings,
  LlmProviderId,
  LlmSamplingPreset,
  LlmThinkingLevel,
  ProviderStatus,
  PublicSettings,
  ReactiveFollowupMode,
  UpdateEmbeddingSettingsRequest,
  UpdateSettingsInput,
} from '@atelier/shared'
import { DB_META, DRIZZLE } from '../database/database.module.js'
import type { AtelierDb, DatabaseMeta } from '../database/database.module.js'
import { appSettings } from '../database/schema.js'
import { assertCredentialUrlBinding, normalizeBaseUrl, resolvePairedCredential } from '../llm-target.js'
import { validateEmbeddingSettingsPatch } from './embedding-settings-validator.js'
import type { ValidatedEmbeddingPatch } from './embedding-settings-validator.js'
import {
  APPROVAL_MODES,
  AUTO_COMPACT_MODES,
  DEFAULT_AGENT_PERMISSIONS,
  defaultEmbeddingModel,
  maskKey,
  parseAgentPermissions,
  parseApprovalMode,
  parseAutoCompactMode,
  parseAutoCompactThreshold,
  parseEmbeddingDtype,
  parseEmbeddingProvider,
  parseReactiveFollowup,
  parseSamplingPreset,
  parseThinkingLevel,
  SAMPLING_PRESETS,
  THINKING_LEVELS,
  validateAgentPermissionsInput,
} from './settings-parsers.js'

export interface ResolvedEmbeddingSettings {
  provider: EmbeddingProviderKind
  model: string
  dtype: EmbeddingOnnxDtype
  hfMirror: string
  baseUrl: string
  apiKey: string
  geminiApiKey: string
  geminiBaseUrl: string
}

export interface ResolvedRuntimeSettings {
  defaultProvider: LlmProviderId
  defaultModel: string
  reactiveFollowup: ReactiveFollowupMode
  autoCritiqueRetry: boolean
  samplingPreset: LlmSamplingPreset
  defaultThinkingLevel: LlmThinkingLevel
  approvalMode: ApprovalMode
  permissions: AgentPermissionSettings
  autoCompactMode: AutoCompactMode
  autoCompactThresholdTokens: number
  deepseekApiKey: string
  deepseekBaseUrl: string
  geminiApiKey: string
  geminiBaseUrl: string
}

@Injectable()
export class SettingsService implements OnModuleInit {
  private cachedReactiveFollowup: ReactiveFollowupMode = parseReactiveFollowup(
    process.env.REACTIVE_FOLLOWUP?.trim(),
  )
  private cachedSamplingPreset: LlmSamplingPreset = parseSamplingPreset(
    process.env.ATELIER_SAMPLING_PRESET?.trim(),
  )
  private cachedThinkingLevel: LlmThinkingLevel = parseThinkingLevel(
    process.env.ATELIER_THINKING_LEVEL?.trim(),
  )
  private cachedApprovalMode: ApprovalMode = parseApprovalMode(
    process.env.ATELIER_APPROVAL_MODE?.trim(),
  )
  private cachedPermissions: AgentPermissionSettings = DEFAULT_AGENT_PERMISSIONS

  constructor(
    @Inject(DRIZZLE) private readonly db: AtelierDb,
    @Inject(DB_META) private readonly dbMeta: DatabaseMeta,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.resolve()
  }

  getReactiveFollowupSync(): ReactiveFollowupMode {
    return this.cachedReactiveFollowup
  }

  getSamplingPresetSync(): LlmSamplingPreset {
    return this.cachedSamplingPreset
  }

  getDefaultThinkingLevelSync(): LlmThinkingLevel {
    return this.cachedThinkingLevel
  }

  getApprovalModeSync(): ApprovalMode {
    return this.cachedApprovalMode
  }

  getPermissionsSync(): AgentPermissionSettings {
    return this.cachedPermissions
  }

  private async readDbMap(): Promise<Map<string, unknown>> {
    const rows = await this.db.select().from(appSettings)
    return new Map(rows.map(r => [r.key, r.value]))
  }

  private async upsert(key: string, value: unknown): Promise<void> {
    await this.db
      .insert(appSettings)
      .values({ key, value, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: appSettings.key,
        set: { value, updatedAt: new Date() },
      })
  }

  async resolve(): Promise<ResolvedRuntimeSettings> {
    const dbMap = await this.readDbMap()
    const str = (key: string): string => {
      const val = dbMap.get(key)
      return typeof val === 'string' ? val.trim() : ''
    }

    const envDsKey = process.env.DEEPSEEK_API_KEY?.trim() ?? ''
    const envGmKey = process.env.GEMINI_API_KEY?.trim() ?? ''
    const dbDsKey = str('deepseekApiKey')
    const dbGmKey = str('geminiApiKey')
    const envDsUrl = (process.env.DEEPSEEK_BASE_URL?.trim() || 'https://api.deepseek.com').replace(/\/+$/, '')
    const envGmUrl = (process.env.GEMINI_BASE_URL?.trim() || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '')
    const dbDsUrl = str('deepseekBaseUrl') || envDsUrl
    const dbGmUrl = str('geminiBaseUrl') || envGmUrl

    const dsPaired = resolvePairedCredential({ dbKey: dbDsKey, dbUrl: dbDsUrl, envKey: envDsKey, envUrl: envDsUrl })
    const gmPaired = resolvePairedCredential({ dbKey: dbGmKey, dbUrl: dbGmUrl, envKey: envGmKey, envUrl: envGmUrl })
    const deepseekApiKey = dsPaired.apiKey
    const deepseekBaseUrl = dsPaired.baseUrl
    const geminiApiKey = gmPaired.apiKey
    const geminiBaseUrl = gmPaired.baseUrl

    const rawProvider = str('defaultProvider') || process.env.DEFAULT_PROVIDER?.trim() || ''
    const defaultProvider: LlmProviderId = rawProvider === 'gemini'
      ? 'gemini'
      : rawProvider === 'deepseek'
        ? 'deepseek'
        : (dbGmKey || envGmKey) && !(dbDsKey || envDsKey)
          ? 'gemini'
          : 'deepseek'

    const rawFollowup = str('reactiveFollowup') || process.env.REACTIVE_FOLLOWUP?.trim() || 'done-only'
    const reactiveFollowup = parseReactiveFollowup(rawFollowup)
    this.cachedReactiveFollowup = reactiveFollowup

    const dbAutoRetry = dbMap.get('autoCritiqueRetry')
    const autoCritiqueRetry = typeof dbAutoRetry === 'boolean'
      ? dbAutoRetry
      : process.env.AUTO_CRITIQUE_RETRY?.trim() === '1'

    const samplingPreset = parseSamplingPreset(
      str('samplingPreset') || process.env.ATELIER_SAMPLING_PRESET?.trim() || 'auto',
    )
    this.cachedSamplingPreset = samplingPreset

    const defaultThinkingLevel = parseThinkingLevel(
      str('defaultThinkingLevel') || process.env.ATELIER_THINKING_LEVEL?.trim() || 'auto',
    )
    this.cachedThinkingLevel = defaultThinkingLevel

    const approvalMode = parseApprovalMode(
      str('approvalMode') || process.env.ATELIER_APPROVAL_MODE?.trim() || 'expensive_only',
    )
    this.cachedApprovalMode = approvalMode

    const permissions = parseAgentPermissions(dbMap.get('agentPermissions'))
    this.cachedPermissions = permissions

    const autoCompactMode = parseAutoCompactMode(dbMap.get('autoCompactMode'))
    const autoCompactThresholdTokens = parseAutoCompactThreshold(dbMap.get('autoCompactThresholdTokens'))

    const defaultModel = str('defaultModel')
      || process.env.DEFAULT_MODEL?.trim()
      || (defaultProvider === 'gemini' ? '' : 'deepseek-chat')

    return {
      defaultProvider,
      defaultModel,
      reactiveFollowup,
      autoCritiqueRetry,
      samplingPreset,
      defaultThinkingLevel,
      approvalMode,
      permissions,
      autoCompactMode,
      autoCompactThresholdTokens,
      deepseekApiKey,
      deepseekBaseUrl,
      geminiApiKey,
      geminiBaseUrl,
    }
  }

  async resolveEmbedding(): Promise<ResolvedEmbeddingSettings> {
    const [dbMap, runtime] = await Promise.all([this.readDbMap(), this.resolve()])
    const str = (key: string): string => {
      const val = dbMap.get(key)
      return typeof val === 'string' ? val.trim() : ''
    }

    const provider = parseEmbeddingProvider(
      str('embedding_provider') || process.env.ATELIER_EMBEDDING_PROVIDER?.trim() || 'local-onnx',
    )
    const model = str('embedding_model')
      || process.env.ATELIER_EMBEDDING_MODEL?.trim()
      || defaultEmbeddingModel(provider)
    const dtype = parseEmbeddingDtype(
      str('embedding_dtype') || process.env.ATELIER_EMBEDDING_DTYPE?.trim() || 'q8',
    )
    const hfMirror = str('embedding_hf_mirror') || process.env.HF_ENDPOINT?.trim() || ''

    const envEmbKey = process.env.ATELIER_EMBEDDING_API_KEY?.trim() ?? ''
    const envEmbUrl = (process.env.ATELIER_EMBEDDING_BASE_URL?.trim() ?? '').replace(/\/+$/, '')
    const dbEmbKey = str('embedding_api_key')
    const dbEmbUrl = str('embedding_base_url')

    const embPaired = resolvePairedCredential({ dbKey: dbEmbKey, dbUrl: dbEmbUrl, envKey: envEmbKey, envUrl: envEmbUrl })
    const apiKey = embPaired.apiKey
    const baseUrl = embPaired.baseUrl

    return {
      provider,
      model,
      dtype,
      hfMirror,
      baseUrl,
      apiKey,
      geminiApiKey: runtime.geminiApiKey,
      geminiBaseUrl: runtime.geminiBaseUrl,
    }
  }

  async getPublic(): Promise<PublicSettings> {
    const dbMap = await this.readDbMap()
    const str = (key: string): string => {
      const val = dbMap.get(key)
      return typeof val === 'string' ? val.trim() : ''
    }
    const resolved = await this.resolve()
    const emb = await this.resolveEmbedding()
    const envDsKey = process.env.DEEPSEEK_API_KEY?.trim() ?? ''
    const envGmKey = process.env.GEMINI_API_KEY?.trim() ?? ''
    const dbDsKey = str('deepseekApiKey')
    const dbGmKey = str('geminiApiKey')

    const dsStatus: ProviderStatus = {
      id: 'deepseek',
      hasApiKey: resolved.deepseekApiKey !== '',
      apiKeyHint: maskKey(resolved.deepseekApiKey),
      baseUrl: resolved.deepseekBaseUrl,
      source: dbDsKey ? 'db' : envDsKey ? 'env' : 'none',
    }
    const gmStatus: ProviderStatus = {
      id: 'gemini',
      hasApiKey: resolved.geminiApiKey !== '',
      apiKeyHint: maskKey(resolved.geminiApiKey),
      baseUrl: resolved.geminiBaseUrl,
      source: dbGmKey ? 'db' : envGmKey ? 'env' : 'none',
    }

    const embeddingPublic: EmbeddingPublicSettings = {
      provider: emb.provider,
      model: emb.model,
      dtype: emb.dtype,
      hfMirror: emb.hfMirror || undefined,
      baseUrl: emb.baseUrl || undefined,
      hasApiKey: emb.apiKey !== '',
      apiKeyHint: emb.apiKey !== '' ? maskKey(emb.apiKey) : undefined,
      dimensions: 768,
    }

    return {
      defaultProvider: resolved.defaultProvider,
      defaultModel: resolved.defaultModel,
      reactiveFollowup: resolved.reactiveFollowup,
      autoCritiqueRetry: resolved.autoCritiqueRetry,
      samplingPreset: resolved.samplingPreset,
      defaultThinkingLevel: resolved.defaultThinkingLevel,
      approvalMode: resolved.approvalMode,
      permissions: resolved.permissions,
      autoCompactMode: resolved.autoCompactMode,
      autoCompactThresholdTokens: resolved.autoCompactThresholdTokens,
      providers: {
        deepseek: dsStatus,
        gemini: gmStatus,
      },
      database: {
        driver: this.dbMeta.driver,
        pgvector: this.dbMeta.pgvector,
        pgTrgm: this.dbMeta.pgTrgm,
      },
      embedding: embeddingPublic,
    }
  }

  async update(input: UpdateSettingsInput): Promise<PublicSettings> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new BadRequestException('请求体必须是 JSON 对象')
    }
    const current = await this.resolve()
    const normalizedUrls: Partial<Record<'deepseekBaseUrl' | 'geminiBaseUrl', string>> = {}
    const urlChecks = [
      {
        label: 'DeepSeek',
        urlKey: 'deepseekBaseUrl' as const,
        keyKey: 'deepseekApiKey' as const,
        currentUrl: current.deepseekBaseUrl,
        currentKey: current.deepseekApiKey,
      },
      {
        label: 'Gemini',
        urlKey: 'geminiBaseUrl' as const,
        keyKey: 'geminiApiKey' as const,
        currentUrl: current.geminiBaseUrl,
        currentKey: current.geminiApiKey,
      },
    ]
    for (const check of urlChecks) {
      const rawUrl = input[check.urlKey]
      const hasNewKey = typeof input[check.keyKey] === 'string' && input[check.keyKey]!.trim() !== ''
      if (hasNewKey && (typeof rawUrl !== 'string' || rawUrl.trim() === '')) {
        throw new BadRequestException(`${check.label} 保存 API Key 时必须同时提交 Base URL`)
      }
      if (typeof rawUrl !== 'string' || rawUrl.trim() === '') continue
      let normalized: string
      try {
        normalized = normalizeBaseUrl(rawUrl)
      } catch (err) {
        throw new BadRequestException(err instanceof Error ? err.message : String(err))
      }
      normalizedUrls[check.urlKey] = normalized
      let currentNormalized = ''
      try {
        currentNormalized = normalizeBaseUrl(check.currentUrl)
      } catch {
        currentNormalized = ''
      }
      try {
        assertCredentialUrlBinding({
          hasSavedKey: check.currentKey !== '',
          savedUrl: currentNormalized,
          nextUrl: normalized,
          providedKey: input[check.keyKey],
          errorMessage: `${check.label} 更换 Base URL 时必须同时填写新的 API Key`,
        })
      } catch (err) {
        throw new BadRequestException(err instanceof Error ? err.message : String(err))
      }
    }

    // Validate all enum & embedding patches BEFORE writing any settings to DB so a 400 error never leaves partial state.
    if (input.defaultThinkingLevel !== undefined && !THINKING_LEVELS.has(input.defaultThinkingLevel)) {
      throw new BadRequestException(`无效的默认思考等级：${String(input.defaultThinkingLevel)}`)
    }
    if (input.approvalMode !== undefined && !APPROVAL_MODES.has(input.approvalMode)) {
      throw new BadRequestException(`无效的审批模式：${String(input.approvalMode)}`)
    }
    if (input.autoCompactMode !== undefined && !AUTO_COMPACT_MODES.has(input.autoCompactMode)) {
      throw new BadRequestException(`无效的自动压缩模式：${String(input.autoCompactMode)}`)
    }
    if (input.autoCompactThresholdTokens !== undefined) {
      const t = input.autoCompactThresholdTokens
      if (typeof t !== 'number' || !Number.isInteger(t) || t < 16_000 || t > 256_000) {
        throw new BadRequestException('字段 autoCompactThresholdTokens 必须是 16000–256000 的整数')
      }
    }
    const validatedPermissions = input.permissions !== undefined
      ? validateAgentPermissionsInput(input.permissions)
      : null
    const embeddingPatch = input.embedding
      ? validateEmbeddingSettingsPatch(input.embedding, await this.resolveEmbedding())
      : null

    if (input.defaultProvider === 'deepseek' || input.defaultProvider === 'gemini') {
      await this.upsert('defaultProvider', input.defaultProvider)
    }
    if (typeof input.defaultModel === 'string') {
      const trimmedModel = input.defaultModel.trim()
      const effectiveProvider = input.defaultProvider === 'deepseek' || input.defaultProvider === 'gemini'
        ? input.defaultProvider
        : (await this.resolve()).defaultProvider
      if (trimmedModel !== '') {
        await this.upsert('defaultModel', trimmedModel)
      } else if (effectiveProvider === 'gemini') {
        await this.upsert('defaultModel', '')
      }
    }
    if (input.reactiveFollowup === 'off' || input.reactiveFollowup === 'done-only' || input.reactiveFollowup === 'all') {
      await this.upsert('reactiveFollowup', input.reactiveFollowup)
      this.cachedReactiveFollowup = input.reactiveFollowup
    }
    if (typeof input.autoCritiqueRetry === 'boolean') {
      await this.upsert('autoCritiqueRetry', input.autoCritiqueRetry)
    }
    if (input.samplingPreset && SAMPLING_PRESETS.has(input.samplingPreset)) {
      await this.upsert('samplingPreset', input.samplingPreset)
      this.cachedSamplingPreset = input.samplingPreset
    }
    if (input.defaultThinkingLevel !== undefined) {
      await this.upsert('defaultThinkingLevel', input.defaultThinkingLevel)
      this.cachedThinkingLevel = input.defaultThinkingLevel
    }
    if (input.approvalMode !== undefined) {
      await this.upsert('approvalMode', input.approvalMode)
      this.cachedApprovalMode = input.approvalMode
    }
    if (validatedPermissions !== null) {
      await this.upsert('agentPermissions', validatedPermissions)
      this.cachedPermissions = validatedPermissions
    }
    if (input.autoCompactMode !== undefined) {
      await this.upsert('autoCompactMode', input.autoCompactMode)
    }
    if (input.autoCompactThresholdTokens !== undefined) {
      await this.upsert('autoCompactThresholdTokens', input.autoCompactThresholdTokens)
    }
    // 空字符串表示保留旧值，只有显式传入非空字符串才更新密钥
    if (typeof input.deepseekApiKey === 'string' && input.deepseekApiKey.trim() !== '') {
      await this.upsert('deepseekApiKey', input.deepseekApiKey.trim())
    }
    if (normalizedUrls.deepseekBaseUrl !== undefined) {
      await this.upsert('deepseekBaseUrl', normalizedUrls.deepseekBaseUrl)
    }
    if (typeof input.geminiApiKey === 'string' && input.geminiApiKey.trim() !== '') {
      await this.upsert('geminiApiKey', input.geminiApiKey.trim())
    }
    if (normalizedUrls.geminiBaseUrl !== undefined) {
      await this.upsert('geminiBaseUrl', normalizedUrls.geminiBaseUrl)
    }
    if (embeddingPatch) {
      await this.applyEmbeddingPatch(embeddingPatch)
    }
    return this.getPublic()
  }

  private async applyEmbeddingPatch(patch: ValidatedEmbeddingPatch): Promise<void> {
    if (patch.provider !== undefined) await this.upsert('embedding_provider', patch.provider)
    if (patch.model !== undefined) await this.upsert('embedding_model', patch.model)
    if (patch.dtype !== undefined) await this.upsert('embedding_dtype', patch.dtype)
    if (patch.hfMirror !== undefined) await this.upsert('embedding_hf_mirror', patch.hfMirror ?? '')
    if (patch.baseUrl !== undefined) await this.upsert('embedding_base_url', patch.baseUrl ?? '')
    if (patch.apiKey !== undefined) await this.upsert('embedding_api_key', patch.apiKey ?? '')
  }
}
