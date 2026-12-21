import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common'
import { ComfyClient } from 'agent-comfyui-workbench-core/comfy'
import { buildCloudHeaders } from 'agent-comfyui-workbench-core/driver'
import {
  effectiveProgressStream,
  effectiveRunWait,
  normalizeApiPrefix,
  normalizeCloudEndpoint,
  prepareActiveCloudProfile,
  prepareCloudProfileUpsert,
  prepareDeleteCloudProfile,
  readCloudProfiles,
  resolveSettings,
  toPublicCloudProfile,
} from 'agent-comfyui-workbench-core/foundation'
import type {
  CloudProfile,
  CloudProfilesFile,
  Settings,
  StoredCloudProvider,
  TogglePatch,
} from 'agent-comfyui-workbench-core/foundation'
import type {
  CloudProfileDto,
  CloudProfilesStateDto,
  CloudProfileUpsertInput,
  CloudTestInput,
  CloudTestResultDto,
  RunConfigDto,
  RunConfigUpdateInput,
} from '@atelier/shared'
import { assertCredentialUrlBinding, normalizeBaseUrl } from '../llm/llm-target.js'
import { SettingsService } from '../settings/settings.service.js'
import { readRunToggles, writeCloudProfilesAtomic, writeRunToggles } from './run-toggles.js'
import { WorkbenchService } from './workbench.service.js'

const ALLOWED_API_KEY_ENV_RE = /^(?:CWB_|COMFY_|COMFYUI_|RUNNINGHUB_)[A-Z0-9_]+$/
const VALID_HEADER_NAME_RE = /^[A-Za-z0-9-]+$/
const HEADER_CONTROL_RE = /[\r\n]/

function assertValidCloudEndpoint(raw: string): string {
  const trimmed = raw.trim()
  const normalized = normalizeCloudEndpoint(trimmed)
  if (!normalized) {
    throw new BadRequestException('云端地址仅允许 https://（或本机回环 http://127.0.0.1 / localhost 调试地址）')
  }
  try {
    normalizeBaseUrl(trimmed)
  } catch (err) {
    throw new BadRequestException(err instanceof Error ? err.message : '云端地址格式不合法')
  }
  return normalized
}

function assertValidApiKeyEnv(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  if (trimmed === '') return ''
  if (!ALLOWED_API_KEY_ENV_RE.test(trimmed)) {
    throw new BadRequestException('环境变量名仅允许以 CWB_、COMFY_、COMFYUI_ 或 RUNNINGHUB_ 开头的大写字母与下划线')
  }
  return trimmed
}

function assertValidHeaders(authHeader?: string, authScheme?: string): void {
  if (typeof authHeader === 'string' && authHeader.trim() !== '' && !VALID_HEADER_NAME_RE.test(authHeader.trim())) {
    throw new BadRequestException('自定义鉴权请求头名称不合法')
  }
  if (typeof authScheme === 'string' && HEADER_CONTROL_RE.test(authScheme)) {
    throw new BadRequestException('自定义鉴权方案不允许包含换行符')
  }
}

function normalizeProvider(raw: unknown, fallback: StoredCloudProvider = 'custom-comfy'): StoredCloudProvider {
  if (raw === 'comfy-cloud' || raw === 'runninghub' || raw === 'custom-comfy') return raw
  return fallback
}

function mapPublicProfile(profile: CloudProfile): CloudProfileDto {
  const pub = toPublicCloudProfile(profile)
  return {
    id: pub.id,
    name: pub.name,
    provider: pub.provider,
    endpoint: pub.endpoint,
    authMode: pub.authMode,
    ...(pub.apiKeyEnv !== undefined ? { apiKeyEnv: pub.apiKeyEnv } : {}),
    hasApiKey: pub.hasApiKey,
    apiKeyMasked: pub.apiKeyMasked,
    apiPrefix: pub.apiPrefix,
    authHeader: pub.authHeader,
    authScheme: pub.authScheme,
    wsTokenParam: pub.wsTokenParam,
    ...(pub.runninghub !== undefined ? { runninghub: pub.runninghub } : {}),
    updatedAt: pub.updatedAt,
  }
}

@Injectable()
export class CloudConfigService {
  private mutationQueue: Promise<unknown> = Promise.resolve()

  constructor(
    @Inject(WorkbenchService) private readonly workbench: WorkbenchService,
    @Inject(SettingsService) private readonly settings: SettingsService,
  ) {}

  private runSerialized<T>(task: () => T | Promise<T>): Promise<T> {
    const next = this.mutationQueue.then(task, task)
    this.mutationQueue = next.then(() => undefined, () => undefined)
    return next
  }

  getProfilesState(): CloudProfilesStateDto {
    const store = readCloudProfiles(this.workbench.getProfilesFilePath())
    return {
      activeProfileId: store.activeProfileId,
      mode: this.workbench.runtime.driver.mode,
      capabilities: { ...this.workbench.runtime.driver.capabilities },
      activeCloud: this.workbench.getActiveCloudSummary(),
      profiles: store.profiles.map(mapPublicProfile),
    }
  }

  async upsertProfile(
    input: CloudProfileUpsertInput,
  ): Promise<CloudProfilesStateDto & { profile: CloudProfileDto }> {
    return this.runSerialized(() => {
      if (!input || typeof input !== 'object') {
        throw new BadRequestException('无效的云端档案请求体')
      }
      const endpoint = assertValidCloudEndpoint(typeof input.endpoint === 'string' ? input.endpoint : '')
      const apiKeyEnv = assertValidApiKeyEnv(typeof input.apiKeyEnv === 'string' ? input.apiKeyEnv : undefined)
      assertValidHeaders(input.authHeader, input.authScheme)

      const filePath = this.workbench.getProfilesFilePath()
      const current = readCloudProfiles(filePath)
      const explicitId = typeof input.id === 'string' ? input.id.trim() : ''
      const existing = explicitId !== '' ? current.profiles.find(p => p.id === explicitId) : undefined

      // Enforce URL + Key paired binding: changing endpoint on an inline-key
      // profile requires re-entering a non-empty API key (unless switching to
      // env auth or explicitly clearing the inline key with preserveExistingKey=false).
      const switchingToEnv = typeof apiKeyEnv === 'string' && apiKeyEnv !== ''
      const explicitlyClearingInlineKey = input.apiKey === '' && input.preserveExistingKey === false
      try {
        assertCredentialUrlBinding({
          hasSavedKey: Boolean(existing?.apiKey),
          savedUrl: existing ? normalizeCloudEndpoint(existing.endpoint) : '',
          nextUrl: endpoint,
          providedKey: input.apiKey,
          allowEmptyKey: switchingToEnv || explicitlyClearingInlineKey,
          errorMessage: '更换云端地址时必须重新填写 API Key',
        })
      } catch (err) {
        throw new BadRequestException(err instanceof Error ? err.message : String(err))
      }

      const rhBag = input.runninghub && typeof input.runninghub === 'object' ? input.runninghub : undefined
      let prepared: { file: CloudProfilesFile; profile: CloudProfile }
      try {
        prepared = prepareCloudProfileUpsert(
          {
            ...(explicitId !== '' ? { id: explicitId } : {}),
            name: typeof input.name === 'string' ? input.name : '',
            provider: normalizeProvider(input.provider),
            endpoint,
            ...(typeof input.apiKey === 'string' ? { apiKey: input.apiKey } : {}),
            ...(apiKeyEnv !== undefined ? { apiKeyEnv } : {}),
            ...(typeof input.preserveExistingKey === 'boolean' ? { preserveExistingKey: input.preserveExistingKey } : {}),
            ...(typeof input.apiPrefix === 'string' ? { apiPrefix: input.apiPrefix } : {}),
            ...(typeof input.authHeader === 'string' ? { authHeader: input.authHeader } : {}),
            ...(typeof input.authScheme === 'string' ? { authScheme: input.authScheme } : {}),
            ...(typeof input.wsTokenParam === 'string' ? { wsTokenParam: input.wsTokenParam } : {}),
            ...(rhBag
              ? {
                  runninghub: {
                    ...(typeof rhBag.defaultAppId === 'string' ? { defaultAppId: rhBag.defaultAppId } : {}),
                    ...(typeof rhBag.pollIntervalMs === 'number' ? { pollIntervalMs: rhBag.pollIntervalMs } : {}),
                  },
                }
              : {}),
          },
          current,
          { activate: input.activate === true },
        )
      } catch (err) {
        throw new BadRequestException(err instanceof Error ? err.message : String(err))
      }

      const affectsActive = input.activate === true || prepared.file.activeProfileId === prepared.profile.id
      try {
        if (affectsActive) {
          this.workbench.refreshDriver({
            store: prepared.file,
            commit: () => writeCloudProfilesAtomic(prepared.file, filePath),
          })
        } else {
          writeCloudProfilesAtomic(prepared.file, filePath)
        }
      } catch (err) {
        throw new BadRequestException(err instanceof Error ? err.message : String(err))
      }

      return {
        profile: mapPublicProfile(prepared.profile),
        ...this.getProfilesState(),
      }
    })
  }

  async activateProfile(profileId: string | null): Promise<CloudProfilesStateDto> {
    return this.runSerialized(() => {
      const normalizedId = profileId === null ? null : (typeof profileId === 'string' ? profileId.trim() : '')
      if (normalizedId === '') {
        throw new BadRequestException('请提供有效的云端档案 ID，或传 null 切换回本机')
      }
      const filePath = this.workbench.getProfilesFilePath()
      const current = readCloudProfiles(filePath)
      let next: CloudProfilesFile
      try {
        next = prepareActiveCloudProfile(normalizedId, current)
      } catch (err) {
        throw new NotFoundException(err instanceof Error ? err.message : String(err))
      }
      try {
        this.workbench.refreshDriver({
          store: next,
          commit: () => writeCloudProfilesAtomic(next, filePath),
        })
      } catch (err) {
        throw new BadRequestException(err instanceof Error ? err.message : String(err))
      }
      return this.getProfilesState()
    })
  }

  async deleteProfile(rawId: string): Promise<CloudProfilesStateDto & { deleted: boolean; resetToLocal: boolean }> {
    return this.runSerialized(() => {
      const id = typeof rawId === 'string' ? rawId.trim() : ''
      if (!id) throw new BadRequestException('缺少云端档案 ID')
      const filePath = this.workbench.getProfilesFilePath()
      const current = readCloudProfiles(filePath)
      const prepared = prepareDeleteCloudProfile(id, current)
      if (!prepared.deleted) {
        throw new NotFoundException(`找不到云端档案：${id}`)
      }
      try {
        if (prepared.resetToLocal) {
          const resetFile: CloudProfilesFile = { ...prepared.file, preferLocal: true }
          this.workbench.refreshDriver({
            store: resetFile,
            commit: () => writeCloudProfilesAtomic(resetFile, filePath),
          })
        } else {
          writeCloudProfilesAtomic(prepared.file, filePath)
        }
      } catch (err) {
        throw new BadRequestException(err instanceof Error ? err.message : String(err))
      }
      return {
        deleted: true,
        resetToLocal: prepared.resetToLocal,
        ...this.getProfilesState(),
      }
    })
  }

  async testConnection(input: CloudTestInput): Promise<CloudTestResultDto> {
    const filePath = this.workbench.getProfilesFilePath()
    const store = readCloudProfiles(filePath)
    const targetId = (typeof input?.profileId === 'string' && input.profileId.trim() !== '')
      ? input.profileId.trim()
      : (typeof input?.id === 'string' && input.id.trim() !== '' ? input.id.trim() : '')
    const existing = targetId !== '' ? store.profiles.find(p => p.id === targetId) : undefined
    if (typeof input?.profileId === 'string' && input.profileId.trim() !== '' && !existing) {
      throw new NotFoundException(`找不到云端档案：${input.profileId.trim()}`)
    }

    const rawEndpoint = typeof input?.endpoint === 'string' && input.endpoint.trim() !== ''
      ? input.endpoint
      : (existing?.endpoint ?? '')
    const endpoint = assertValidCloudEndpoint(rawEndpoint)
    const apiKeyEnv = assertValidApiKeyEnv(typeof input?.apiKeyEnv === 'string' ? input.apiKeyEnv : existing?.apiKeyEnv)
    assertValidHeaders(input?.authHeader ?? existing?.authHeader, input?.authScheme ?? existing?.authScheme)

    const switchingToEnv = typeof apiKeyEnv === 'string' && apiKeyEnv !== ''
    if (typeof input?.endpoint === 'string' && input.endpoint.trim() !== '') {
      try {
        assertCredentialUrlBinding({
          hasSavedKey: Boolean(existing?.apiKey),
          savedUrl: existing ? normalizeCloudEndpoint(existing.endpoint) : '',
          nextUrl: endpoint,
          providedKey: input.apiKey,
          allowEmptyKey: switchingToEnv || input.apiKey === '',
          errorMessage: '更换云端地址时必须重新填写 API Key',
        })
      } catch (err) {
        throw new BadRequestException(err instanceof Error ? err.message : String(err))
      }
    }

    const provider = normalizeProvider(input?.provider, existing?.provider ?? 'custom-comfy')
    const resolvedKey = switchingToEnv
      ? (process.env[apiKeyEnv] ?? '').trim()
      : (typeof input?.apiKey === 'string' ? input.apiKey.trim() : (existing?.apiKey ?? '').trim())

    const base = resolveSettings({}, process.env)
    const testSettings: Settings = {
      ...base,
      mode: 'cloud',
      cloud: {
        provider,
        endpoint,
        apiKey: resolvedKey,
        apiPrefix: normalizeApiPrefix(typeof input?.apiPrefix === 'string' ? input.apiPrefix : (existing?.apiPrefix ?? '')),
        authHeader: typeof input?.authHeader === 'string' ? input.authHeader.trim() : (existing?.authHeader ?? ''),
        authScheme: typeof input?.authScheme === 'string' ? input.authScheme.trim() : (existing?.authScheme ?? ''),
        wsTokenParam: typeof input?.wsTokenParam === 'string' ? input.wsTokenParam.trim() : (existing?.wsTokenParam ?? ''),
        runninghub: {
          defaultAppId: existing?.runninghub?.defaultAppId ?? '',
          pollIntervalMs: existing?.runninghub?.pollIntervalMs ?? 2_000,
        },
      },
    }

    return probeCloudEndpoint(testSettings)
  }

  async getRunConfig(): Promise<RunConfigDto> {
    const toggles = readRunToggles(this.workbench.getTogglesFilePath())
    const current = this.workbench.getCurrentSettings()
    const resolved = await this.settings.resolve()
    return {
      progressStream: effectiveProgressStream(current, toggles),
      progressStreamSource: toggles.progressStream !== undefined ? 'toggle' : 'config',
      runWait: effectiveRunWait(current, toggles),
      runWaitSource: toggles.runWait !== undefined ? 'toggle' : 'config',
      runWaitMaxMs: current.runWaitMaxMs,
      reactiveFollowup: resolved.reactiveFollowup,
      autoCritiqueRetry: resolved.reactiveFollowup === 'off' ? false : resolved.autoCritiqueRetry,
    }
  }

  async updateRunConfig(input: RunConfigUpdateInput): Promise<RunConfigDto> {
    if (!input || typeof input !== 'object') {
      throw new BadRequestException('无效的运行配置请求体')
    }
    const togglePatch: TogglePatch = {}
    if (input.progressStream === null || typeof input.progressStream === 'boolean') {
      togglePatch.progressStream = input.progressStream
    }
    if (input.runWait === null || input.runWait === 'async' || input.runWait === 'sync') {
      togglePatch.runWait = input.runWait
    }
    if (Object.keys(togglePatch).length > 0) {
      writeRunToggles(this.workbench.getTogglesFilePath(), togglePatch)
    }

    const wantsFollowup = input.reactiveFollowup === 'off'
      || input.reactiveFollowup === 'done-only'
      || input.reactiveFollowup === 'all'
    const wantsAutoRetry = typeof input.autoCritiqueRetry === 'boolean'
    if (wantsFollowup || wantsAutoRetry) {
      const nextFollowup = wantsFollowup ? input.reactiveFollowup : undefined
      const nextAutoRetry = nextFollowup === 'off'
        ? false
        : (wantsAutoRetry ? input.autoCritiqueRetry : undefined)
      await this.settings.update({
        ...(nextFollowup !== undefined ? { reactiveFollowup: nextFollowup } : {}),
        ...(nextAutoRetry !== undefined ? { autoCritiqueRetry: nextAutoRetry } : {}),
      })
    }

    return this.getRunConfig()
  }
}

async function probeCloudEndpoint(settings: Settings): Promise<CloudTestResultDto> {
  const startedAt = Date.now()
  const { provider, endpoint, apiKey } = settings.cloud
  if (provider === 'runninghub') {
    if (!apiKey) {
      return { ok: false, latencyMs: Date.now() - startedAt, provider, detail: 'RunningHub 需要配置 API Key' }
    }
    try {
      const res = await fetch(`${endpoint}/uc/openapi/accountStatus`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ apikey: apiKey, apiKey }),
        redirect: 'manual',
        signal: AbortSignal.timeout(5_000),
      })
      const latencyMs = Date.now() - startedAt
      if (res.status >= 300 && res.status < 400) {
        return { ok: false, latencyMs, provider, detail: `云端地址返回重定向（HTTP ${res.status}），已拒绝跟随` }
      }
      if (res.status === 401 || res.status === 403) {
        return { ok: false, latencyMs, provider, detail: `鉴权失败（HTTP ${res.status}）` }
      }
      if (!res.ok) {
        return { ok: false, latencyMs, provider, detail: `HTTP ${res.status}` }
      }
      const parsed = (await res.json().catch(() => null)) as { code?: unknown; msg?: unknown } | null
      if (parsed && parsed.code !== undefined && parsed.code !== 0) {
        return { ok: false, latencyMs, provider, detail: String(parsed.msg ?? `code ${parsed.code}`) }
      }
      return { ok: true, latencyMs, provider, detail: 'RunningHub 账户接口连通正常' }
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - startedAt,
        provider,
        detail: err instanceof Error ? err.message : String(err),
      }
    }
  }

  const { headers, authHeaders } = buildCloudHeaders(settings)
  const client = new ComfyClient({
    baseUrl: endpoint,
    headers,
    apiPrefix: settings.cloud.apiPrefix,
    authHeaders,
    cloudCompat: true,
    requestTimeoutMs: 5_000,
  })
  try {
    await client.systemStats({ timeoutMs: 5_000, skipEnsure: true })
    let modelCount: number | undefined
    try {
      const info = await client.objectInfo(false, { timeoutMs: 3_000, skipEnsure: true })
      const ckpt = (info.CheckpointLoaderSimple as { input?: { required?: { ckpt_name?: unknown[] } } } | undefined)
        ?.input?.required?.ckpt_name?.[0]
      if (Array.isArray(ckpt)) modelCount = ckpt.length
    } catch {
      // /object_info probe is optional
    }
    return {
      ok: true,
      latencyMs: Date.now() - startedAt,
      provider,
      detail: 'ComfyUI 云端服务连通正常',
      ...(modelCount !== undefined ? { modelCount } : {}),
    }
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      provider,
      detail: err instanceof Error ? err.message : String(err),
    }
  }
}
