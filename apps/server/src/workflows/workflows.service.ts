import fs from 'node:fs'
import path from 'node:path'
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common'
import { availableModels, missingModels, suggestModels } from 'agent-comfyui-workbench-core/comfy'
import type { ObjectInfo } from 'agent-comfyui-workbench-core/comfy'
import {
  enrichSurfaceWithObjectInfo,
  exportWorkflowBundle,
  isSafeWorkflowId,
  listEntries,
  normalizedPresets,
  readEntry,
  WorkflowBundleTooLargeError,
  WorkflowSkillHashError,
  WorkflowSkillTooLargeError,
  writeMeta,
  writeWorkflowSkill,
} from 'agent-comfyui-workbench-core/workflow'
import type { WorkflowIOSurface, WorkflowSkill } from 'agent-comfyui-workbench-core/workflow'
import type {
  WorkflowAuditDto,
  WorkflowBootstrapResultDto,
  WorkflowBundlePreviewDto,
  WorkflowCloudBindingDto,
  WorkflowImportResultDto,
  WorkflowListItemDto,
  WorkflowListResponse,
  WorkflowSurfaceDto,
  WorkflowUpdateInput,
  WorkflowUpdateResult,
} from '@atelier/shared'
import { WorkbenchService } from '../workbench/workbench.service.js'
import { importWorkflowFromJsonOrPng, previewOrCommitWorkflowBundle } from './workflow-import.js'

function assertSafeId(id: string): string {
  if (!isSafeWorkflowId(id)) {
    throw new BadRequestException(`工作流 ID 非法：${id}`)
  }
  return id
}

function extractRunningHubCloud(meta: unknown): WorkflowCloudBindingDto | undefined {
  if (!meta || typeof meta !== 'object') return undefined
  const cloud = (meta as { cloud?: unknown }).cloud
  if (!cloud || typeof cloud !== 'object') return undefined
  const bag = cloud as { provider?: unknown; webappId?: unknown; workflowId?: unknown }
  if (bag.provider !== 'runninghub') return undefined
  const webappId = typeof bag.webappId === 'string' ? bag.webappId.trim() : ''
  const workflowId = typeof bag.workflowId === 'string' ? bag.workflowId.trim() : ''
  if (!webappId && !workflowId) return undefined
  return {
    provider: 'runninghub',
    ...(webappId ? { webappId } : {}),
    ...(workflowId ? { workflowId } : {}),
  }
}

function normalizeCloudInput(raw: unknown): WorkflowCloudBindingDto | null | undefined {
  if (raw === undefined) return undefined
  if (raw === null) return null
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new BadRequestException('cloud 映射必须是对象或 null')
  }
  const bag = raw as { provider?: unknown; webappId?: unknown; workflowId?: unknown }
  if (bag.provider !== 'runninghub') {
    throw new BadRequestException('当前仅支持 provider="runninghub" 的工作流云端映射')
  }
  if (bag.webappId !== undefined && typeof bag.webappId !== 'string') {
    throw new BadRequestException('cloud.webappId 必须是字符串')
  }
  if (bag.workflowId !== undefined && typeof bag.workflowId !== 'string') {
    throw new BadRequestException('cloud.workflowId 必须是字符串')
  }
  const webappId = (bag.webappId ?? '').trim()
  const workflowId = (bag.workflowId ?? '').trim()
  if (webappId.length > 128 || workflowId.length > 128) {
    throw new BadRequestException('RunningHub ID 长度不能超过 128 个字符')
  }
  if (!webappId && !workflowId) return null
  return {
    provider: 'runninghub',
    ...(webappId ? { webappId } : {}),
    ...(workflowId ? { workflowId } : {}),
  }
}

function toListItem(
  surface: WorkflowIOSurface,
  available: ReadonlySet<string> | null,
  presetsRaw?: unknown,
  skill?: Pick<WorkflowSkill, 'hash' | 'summary'>,
  meta?: unknown,
): WorkflowListItemDto {
  const primary = surface.models.find(m => m.primary === true) ?? surface.models[0]
  const presets = Object.keys(normalizedPresets(presetsRaw))
  const skillSummary = typeof skill?.summary === 'string' ? skill.summary : ''
  const missing = available ? missingModels(surface.models, available) : []
  const modelHint = missing.length > 0 && available
    ? `本机没有：${missing.join('、')}。可用替代：${suggestModels(available, primary?.kind ?? 'checkpoint').join('、') || '（无）'}`
    : undefined
  const cloud = extractRunningHubCloud(meta)

  return {
    workflowId: surface.workflowId,
    title: surface.title,
    description: surface.description,
    undescribed: surface.description === '',
    hasSkill: skill !== undefined,
    ...(skillSummary ? { skillSummary } : {}),
    model: primary?.name ?? '',
    modelKind: primary?.kind ?? '',
    otherModels: surface.models.filter(m => m !== primary).map(m => m.name),
    inputKinds: [...new Set(surface.inputs.map(s => s.type))],
    inputCount: surface.inputs.length,
    imageSlots: surface.inputs.filter(s => s.type === 'image').map(s => s.name),
    audioSlots: surface.inputs.filter(s => s.type === 'audio').map(s => s.name),
    basicCount: surface.inputs.filter(s => s.group === 'basic').length,
    outputs: surface.outputs.map(o => ({ kind: o.kind, count: o.count })),
    nodes: surface.meta.nodeCount,
    workflowHash: surface.workflowHash,
    enabled: surface.enabled,
    presets,
    ...(missing.length > 0 ? { missingModels: missing } : {}),
    ...(modelHint ? { modelHint } : {}),
    ...(cloud ? { cloud } : {}),
  }
}

@Injectable()
export class WorkflowsService {
  private readonly changeListeners = new Set<() => void>()

  constructor(@Inject(WorkbenchService) private readonly workbench: WorkbenchService) {}

  onChanged(listener: () => void): () => void {
    this.changeListeners.add(listener)
    return () => { this.changeListeners.delete(listener) }
  }

  notifyExternalChange(): void {
    for (const listener of this.changeListeners) {
      try { listener() } catch { /* ignore listener errors */ }
    }
  }

  private get workflowsDir(): string {
    return this.workbench.runtime.workflowsDir
  }

  private async fetchObjectInfoNonBlocking(refresh = false, timeoutMs = 2_000): Promise<ObjectInfo | undefined> {
    try {
      const info = await this.workbench.runtime.driver.nodes.objectInfo(refresh, {
        timeoutMs,
        skipEnsure: true,
      })
      return info && typeof info === 'object' && !Array.isArray(info) ? (info as ObjectInfo) : undefined
    } catch {
      return undefined
    }
  }

  async list(opts?: { refresh?: boolean; inputs?: string }): Promise<WorkflowListResponse> {
    const info = await this.fetchObjectInfoNonBlocking(Boolean(opts?.refresh), 2_000)
    const available = info ? availableModels(info) : null
    const { entries, broken } = listEntries(this.workflowsDir)
    const wantInput = opts?.inputs?.trim().toLowerCase() ?? ''
    const filtered = wantInput
      ? entries.filter(e => e.surface.inputs.some(s => s.type.toLowerCase() === wantInput))
      : entries
    return {
      workflows: filtered.map(e => toListItem(e.surface, available, e.meta?.presets, e.skill, e.meta)),
      ...(broken.length > 0 ? { broken } : {}),
    }
  }

  /** Non-network local read of a workflow's skill snapshot (avoids 2s ComfyUI object_info probe). */
  getSkillSnapshot(rawId: string): {
    workflowId: string
    title: string
    enabled: boolean
    skill: string
    skillHash: string
  } {
    const id = assertSafeId(rawId)
    const entry = readEntry(this.workflowsDir, id)
    if (!entry) throw new NotFoundException(`找不到工作流：${id}`)
    return {
      workflowId: entry.surface.workflowId,
      title: entry.surface.title,
      enabled: entry.surface.enabled,
      skill: entry.skill?.content ?? '',
      skillHash: entry.skill?.hash ?? '',
    }
  }

  async getDetail(rawId: string, refresh = false): Promise<WorkflowSurfaceDto> {
    const id = assertSafeId(rawId)
    const entry = readEntry(this.workflowsDir, id)
    if (!entry) throw new NotFoundException(`找不到工作流：${id}`)

    // Never call driver.workflows.inspect() (it omits skipEnsure and can hang cold-starting ComfyUI).
    const info = await this.fetchObjectInfoNonBlocking(refresh, 2_000)
    const surface = info ? enrichSurfaceWithObjectInfo(entry.surface, info) : entry.surface
    const available = info ? availableModels(info) : null
    const missing = available ? missingModels(surface.models, available) : []
    const primary = surface.models.find(m => m.primary === true) ?? surface.models[0]
    const modelHint = missing.length > 0 && available
      ? `本机没有：${missing.join('、')}。可用替代：${suggestModels(available, primary?.kind ?? 'checkpoint').join('、') || '（无）'}`
      : undefined

    const cloud = extractRunningHubCloud(entry.meta)
    return {
      workflowId: surface.workflowId,
      title: surface.title,
      description: surface.description,
      enabled: surface.enabled,
      workflowHash: surface.workflowHash,
      inputs: surface.inputs.map(s => ({
        name: s.name,
        type: s.type,
        group: s.group,
        required: s.required,
        ...(s.default !== undefined ? { default: s.default } : {}),
        ...(s.options !== undefined ? { options: s.options } : {}),
        ...(s.label !== undefined ? { label: s.label } : {}),
        ...(s.hint !== undefined ? { hint: s.hint } : {}),
      })),
      outputs: surface.outputs.map(o => ({ kind: o.kind, count: o.count })),
      meta: { nodeCount: surface.meta.nodeCount },
      presets: Object.keys(normalizedPresets(entry.meta?.presets)),
      hasSkill: entry.skill !== undefined,
      skill: entry.skill?.content ?? '',
      skillHash: entry.skill?.hash ?? '',
      ...(missing.length > 0 ? { missingModels: missing } : {}),
      ...(modelHint ? { modelHint } : {}),
      ...(cloud ? { cloud } : {}),
    }
  }

  update(rawId: string, input: WorkflowUpdateInput): WorkflowUpdateResult {
    const id = assertSafeId(rawId)
    const entry = readEntry(this.workflowsDir, id)
    if (!entry) throw new NotFoundException(`找不到工作流：${id}`)

    let presetsAfterDelete: Record<string, Record<string, unknown>> | undefined
    const removePreset = typeof input.removePreset === 'string' ? input.removePreset.trim() : ''
    if (removePreset !== '') {
      presetsAfterDelete = normalizedPresets(entry.meta?.presets)
      if (!Object.hasOwn(presetsAfterDelete, removePreset)) {
        throw new NotFoundException(`没有这个预设：${removePreset}`)
      }
      delete presetsAfterDelete[removePreset]
    }

    if (typeof input.skill === 'string') {
      const expectSkillHash = typeof input.expectSkillHash === 'string' && input.expectSkillHash.trim() !== ''
        ? input.expectSkillHash.trim()
        : undefined
      try {
        writeWorkflowSkill(this.workflowsDir, id, input.skill, {
          mode: 'replace',
          ...(expectSkillHash !== undefined
            ? { expectSkillHash }
            : { requireExpectHashWhenReplacing: false }),
        })
      } catch (err) {
        if (err instanceof WorkflowSkillHashError) {
          throw new ConflictException({
            ok: false,
            error: err.code,
            currentSkillHash: err.currentSkillHash,
            message: err.message,
          })
        }
        if (err instanceof WorkflowSkillTooLargeError) {
          throw new PayloadTooLargeException(err.message)
        }
        throw new BadRequestException(err instanceof Error ? err.message : String(err))
      }
    }

    const cloudPatch = normalizeCloudInput(input.cloud)
    const hasMetaPatch = typeof input.title === 'string'
      || typeof input.description === 'string'
      || typeof input.enabled === 'boolean'
      || presetsAfterDelete !== undefined
      || cloudPatch !== undefined
    if (hasMetaPatch) {
      const baseMeta: Record<string, unknown> = { ...(entry.meta ?? {}) }
      if (cloudPatch === null) {
        delete baseMeta.cloud
      } else if (cloudPatch !== undefined) {
        baseMeta.cloud = cloudPatch
      }
      writeMeta(this.workflowsDir, id, {
        ...baseMeta,
        ...(typeof input.title === 'string' ? { title: input.title.trim() } : {}),
        ...(typeof input.description === 'string' ? { description: input.description.trim() } : {}),
        ...(typeof input.enabled === 'boolean' ? { enabled: input.enabled } : {}),
        ...(presetsAfterDelete !== undefined ? { presets: presetsAfterDelete } : {}),
        updatedAt: new Date().toISOString(),
        updatedBy: 'user' as const,
      })
    }

    const updated = readEntry(this.workflowsDir, id)
    const updatedCloud = extractRunningHubCloud(updated?.meta)
    this.notifyExternalChange()
    return {
      workflowId: id,
      enabled: updated?.surface.enabled ?? true,
      title: updated?.surface.title ?? '',
      description: updated?.surface.description ?? '',
      presets: Object.keys(normalizedPresets(updated?.meta?.presets)),
      hasSkill: updated?.skill !== undefined,
      skill: updated?.skill?.content ?? '',
      skillHash: updated?.skill?.hash ?? '',
      ...(updated?.skill?.summary ? { skillSummary: updated.skill.summary } : {}),
      ...(updatedCloud ? { cloud: updatedCloud } : {}),
    }
  }

  remove(rawId: string): { ok: true; workflowId: string } {
    const id = assertSafeId(rawId)
    const removed = this.workbench.runtime.driver.workflows.remove(id)
    if (fs.existsSync(path.join(this.workflowsDir, `${id}.json`))) {
      throw new InternalServerErrorException(`无法删除 ${id}.json：可能被占用或没有权限`)
    }
    if (!removed) throw new NotFoundException(`找不到工作流：${id}`)
    this.notifyExternalChange()
    return { ok: true, workflowId: id }
  }

  async audit(refresh = false): Promise<WorkflowAuditDto> {
    try {
      const res = await this.workbench.runtime.driver.workflows.audit({ refresh, timeoutMs: 5_000 })
      const bag = res as unknown as Record<string, unknown>
      return {
        ok: bag.ok === true,
        ...(typeof bag.error === 'string' ? { error: bag.error } : {}),
        ...(typeof bag.healthy === 'number' ? { healthy: bag.healthy } : {}),
        ...(typeof bag.total === 'number' ? { total: bag.total } : {}),
        ...(typeof bag.verdict === 'string' ? { verdict: bag.verdict } : {}),
        dead: Array.isArray(bag.dead) ? (bag.dead as WorkflowAuditDto['dead']) : [],
        degraded: Array.isArray(bag.degraded) ? (bag.degraded as WorkflowAuditDto['degraded']) : [],
      }
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err), dead: [], degraded: [] }
    }
  }

  async bootstrap(kinds?: string[]): Promise<WorkflowBootstrapResultDto> {
    const valid = (kinds ?? []).filter(
      (k): k is 'txt2img' | 'img2img' | 'inpaint' => k === 'txt2img' || k === 'img2img' || k === 'inpaint',
    )
    const result = await this.workbench.runtime.driver.workflows.bootstrap(
      valid.length > 0 ? { kinds: valid } : {},
    )
    const created = Array.isArray(result.created) ? result.created : []
    if (created.length > 0) this.notifyExternalChange()
    return {
      created,
      skipped: Array.isArray(result.skipped) ? result.skipped : [],
      ...(typeof result.blocked === 'string' ? { blocked: result.blocked } : {}),
    }
  }

  exportBundle(rawId: string): { filename: string; buffer: Buffer; redactedCount: number } {
    const id = assertSafeId(rawId)
    try {
      return exportWorkflowBundle(this.workflowsDir, id)
    } catch (err) {
      if (err instanceof WorkflowBundleTooLargeError) {
        throw new PayloadTooLargeException(err.message)
      }
      throw new NotFoundException(err instanceof Error ? err.message : String(err))
    }
  }

  async importWorkflow(opts: {
    file?: { buffer: Buffer; originalname?: string; mimetype?: string }
    body?: Record<string, unknown>
  }): Promise<WorkflowImportResultDto> {
    const res = await importWorkflowFromJsonOrPng({
      workflowsDir: this.workflowsDir,
      loadObjectInfo: () => this.fetchObjectInfoNonBlocking(false, 3_000) as Promise<Record<string, unknown> | undefined>,
      ...opts,
    })
    this.notifyExternalChange()
    return res
  }

  async importBundle(opts: {
    buffer: Buffer
    preview?: unknown
    workflowId?: string
    overwrite?: unknown
    modelMap?: unknown
  }): Promise<WorkflowBundlePreviewDto | WorkflowImportResultDto> {
    const res = await previewOrCommitWorkflowBundle({
      workflowsDir: this.workflowsDir,
      loadObjectInfo: () => this.fetchObjectInfoNonBlocking(false, 3_000) as Promise<Record<string, unknown> | undefined>,
      ...opts,
    })
    if ('workflowId' in res && 'replaced' in res) {
      this.notifyExternalChange()
    }
    return res
  }
}
