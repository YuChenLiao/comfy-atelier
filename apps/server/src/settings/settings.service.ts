import { Inject, Injectable } from '@nestjs/common'
import type {
  LlmProviderId,
  ProviderStatus,
  PublicSettings,
  ToolsetMode,
  UpdateSettingsInput,
} from '@atelier/shared'
import { DB_META, DRIZZLE } from '../database/database.module.js'
import type { AtelierDb, DatabaseMeta } from '../database/database.module.js'
import { appSettings } from '../database/schema.js'

export interface ResolvedRuntimeSettings {
  defaultProvider: LlmProviderId
  defaultModel: string
  defaultToolset: ToolsetMode
  deepseekApiKey: string
  deepseekBaseUrl: string
  geminiApiKey: string
}

function maskKey(key: string): string {
  const trimmed = key.trim()
  if (trimmed === '') return ''
  if (trimmed.length <= 6) return '••••'
  return `••••${trimmed.slice(-4)}`
}

@Injectable()
export class SettingsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: AtelierDb,
    @Inject(DB_META) private readonly dbMeta: DatabaseMeta,
  ) {}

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

    const rawProvider = str('defaultProvider') || process.env.DEFAULT_PROVIDER?.trim() || ''
    const defaultProvider: LlmProviderId = rawProvider === 'gemini'
      ? 'gemini'
      : rawProvider === 'deepseek'
        ? 'deepseek'
        : (dbGmKey || envGmKey) && !(dbDsKey || envDsKey)
          ? 'gemini'
          : 'deepseek'

    const rawToolset = str('defaultToolset') || process.env.DEFAULT_TOOLSET?.trim() || 'lite'
    const defaultToolset: ToolsetMode = rawToolset === 'full' || rawToolset === 'core' ? rawToolset : 'lite'

    const defaultModel = str('defaultModel')
      || process.env.DEFAULT_MODEL?.trim()
      || (defaultProvider === 'gemini' ? 'gemini-2.5-flash' : 'deepseek-chat')

    return {
      defaultProvider,
      defaultModel,
      defaultToolset,
      deepseekApiKey: dbDsKey || envDsKey,
      deepseekBaseUrl: (str('deepseekBaseUrl') || process.env.DEEPSEEK_BASE_URL?.trim() || 'https://api.deepseek.com').replace(/\/+$/, ''),
      geminiApiKey: dbGmKey || envGmKey,
    }
  }

  async getPublic(): Promise<PublicSettings> {
    const dbMap = await this.readDbMap()
    const str = (key: string): string => {
      const val = dbMap.get(key)
      return typeof val === 'string' ? val.trim() : ''
    }
    const resolved = await this.resolve()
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
      source: dbGmKey ? 'db' : envGmKey ? 'env' : 'none',
    }

    return {
      defaultProvider: resolved.defaultProvider,
      defaultModel: resolved.defaultModel,
      defaultToolset: resolved.defaultToolset,
      providers: {
        deepseek: dsStatus,
        gemini: gmStatus,
      },
      database: {
        driver: this.dbMeta.driver,
        pgvector: this.dbMeta.pgvector,
        pgTrgm: this.dbMeta.pgTrgm,
      },
    }
  }

  async update(input: UpdateSettingsInput): Promise<PublicSettings> {
    if (input.defaultProvider === 'deepseek' || input.defaultProvider === 'gemini') {
      await this.upsert('defaultProvider', input.defaultProvider)
    }
    if (typeof input.defaultModel === 'string' && input.defaultModel.trim() !== '') {
      await this.upsert('defaultModel', input.defaultModel.trim())
    }
    if (input.defaultToolset === 'lite' || input.defaultToolset === 'core' || input.defaultToolset === 'full') {
      await this.upsert('defaultToolset', input.defaultToolset)
    }
    // 空字符串表示保留旧值，只有显式传入非空字符串才更新密钥
    if (typeof input.deepseekApiKey === 'string' && input.deepseekApiKey.trim() !== '') {
      await this.upsert('deepseekApiKey', input.deepseekApiKey.trim())
    }
    if (typeof input.deepseekBaseUrl === 'string' && input.deepseekBaseUrl.trim() !== '') {
      await this.upsert('deepseekBaseUrl', input.deepseekBaseUrl.trim().replace(/\/+$/, ''))
    }
    if (typeof input.geminiApiKey === 'string' && input.geminiApiKey.trim() !== '') {
      await this.upsert('geminiApiKey', input.geminiApiKey.trim())
    }
    return this.getPublic()
  }
}
