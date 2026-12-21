import fs from 'node:fs'
import path from 'node:path'
import { BadRequestException, ForbiddenException } from '@nestjs/common'
import { readEntry } from 'agent-comfyui-workbench-core/workflow'
import type {
  PipelineDraftCandidateDto,
  PipelineRefineConfigDto,
  PipelineRunDto,
  WorkflowSlotDto,
} from '@atelier/shared'
import type { pipelineRuns } from '../database/schema.js'
import type { WorkbenchService } from '../workbench/workbench.service.js'

const MEDIA_SLOT_TYPES = new Set(['image', 'mask', 'audio'])

export function toPipelineRunDto(row: typeof pipelineRuns.$inferSelect): PipelineRunDto {
  return {
    id: row.id,
    conversationId: row.conversationId,
    title: row.title,
    status: row.status,
    pickMode: row.pickMode,
    draftWorkflowId: row.draftWorkflowId,
    draftCount: row.draftCount,
    draftVars: row.draftVars ?? {},
    draftPromptIds: row.draftPromptIds ?? [],
    candidates: row.candidates ?? [],
    pickedPromptId: row.pickedPromptId ?? null,
    pickedArtifactIndex: row.pickedArtifactIndex ?? null,
    pickedAssetId: row.pickedAssetId ?? null,
    pickedPath: row.pickedPath ?? null,
    refine: row.refineConfig,
    refinePromptId: row.refinePromptId ?? null,
    refineArtifacts: row.refineArtifacts ?? [],
    error: row.error ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
  }
}

export function normalizeRefineConfig(raw?: Partial<PipelineRefineConfigDto>): PipelineRefineConfigDto {
  let mode: 'deterministic' | 'agent' = 'deterministic'
  if (raw?.mode !== undefined) {
    if (raw.mode !== 'deterministic' && raw.mode !== 'agent') {
      throw new BadRequestException(`无效的精修模式：${String(raw.mode)}（仅支持 deterministic 或 agent）`)
    }
    mode = raw.mode
  }
  const workflowId = typeof raw?.workflowId === 'string' && raw.workflowId.trim() ? raw.workflowId.trim() : undefined
  const imageVarKey = typeof raw?.imageVarKey === 'string' && raw.imageVarKey.trim() ? raw.imageVarKey.trim() : undefined
  const vars = raw?.vars && typeof raw.vars === 'object' && !Array.isArray(raw.vars)
    ? { ...raw.vars }
    : undefined
  const instruction = typeof raw?.instruction === 'string' && raw.instruction.trim()
    ? raw.instruction.trim().slice(0, 2000)
    : undefined
  return {
    mode,
    ...(workflowId ? { workflowId } : {}),
    ...(imageVarKey ? { imageVarKey } : {}),
    ...(vars && Object.keys(vars).length > 0 ? { vars } : {}),
    ...(instruction ? { instruction } : {}),
  }
}

export function validatePipelineVars(
  vars: Record<string, unknown>,
  surfaceInputs: readonly WorkflowSlotDto[],
  workbench: Pick<WorkbenchService, 'isAuthorizedPath'>,
): Record<string, unknown> {
  const byName = new Map(surfaceInputs.map(s => [s.name, s]))
  const out: Record<string, unknown> = {}

  for (const [key, value] of Object.entries(vars)) {
    const slot = byName.get(key)
    if (!slot) {
      throw new BadRequestException(`工作流未暴露变量「${key}」`)
    }
    const slotType = slot.type.toLowerCase()
    if (
      MEDIA_SLOT_TYPES.has(slotType)
      && typeof value === 'string'
      && value.trim() !== ''
    ) {
      const trimmed = value.trim()
      const looksLikeLocalPath = /[\\/]/.test(trimmed)
        || path.isAbsolute(trimmed)
        || trimmed.includes(':')
        || trimmed === '.'
        || trimmed === '..'
        || fs.existsSync(trimmed)
      if (looksLikeLocalPath && !workbench.isAuthorizedPath(trimmed)) {
        throw new ForbiddenException(`变量「${key}」引用了未授权的本地文件路径`)
      }
    }
    out[key] = value
  }
  return out
}

export function detectSeedSlotName(surfaceInputs: readonly WorkflowSlotDto[]): string | null {
  const exact = ['seed', 'noise_seed', 'random_seed']
  for (const name of exact) {
    if (surfaceInputs.some(s => s.name === name)) return name
  }
  const numericSeed = surfaceInputs.find(
    s => /seed/i.test(s.name) && (s.type === 'number' || s.type === 'integer' || s.type === 'int'),
  )
  return numericSeed?.name ?? null
}

export function buildDraftBatchRuns(
  draftCount: number,
  seedSlotName: string | null,
): Array<{ vars?: Record<string, unknown> }> {
  const used = new Set<number>()
  const nextSeed = (): number => {
    let candidate = Math.floor(Math.random() * 2_147_483_646) + 1
    while (used.has(candidate)) {
      candidate = (candidate % 2_147_483_646) + 1
    }
    used.add(candidate)
    return candidate
  }
  return Array.from({ length: draftCount }, () => (
    seedSlotName ? { vars: { [seedSlotName]: nextSeed() } } : {}
  ))
}

export function resolveRefineImageSlot(
  surfaceInputs: readonly WorkflowSlotDto[],
  explicitKey?: string,
): string {
  const imageSlots = surfaceInputs.filter(s => s.type.toLowerCase() === 'image')
  if (explicitKey) {
    const matched = imageSlots.find(s => s.name === explicitKey)
    if (!matched) {
      throw new BadRequestException(
        `目标精修工作流不存在类型为 image 的输入槽位「${explicitKey}」`,
      )
    }
    return matched.name
  }
  if (imageSlots.length === 0) {
    throw new BadRequestException(
      '目标精修工作流未暴露类型为 image 的输入槽位，请更换精修/超分工作流或改用「交由 Agent 决策精修」',
    )
  }
  const preferred = imageSlots.find(s => s.required)
    ?? imageSlots.find(s => s.group === 'basic')
    ?? imageSlots.find(s => /^(image|input_image|init_image)$/i.test(s.name))
    ?? imageSlots[0]!
  return preferred.name
}

export function extractSidecarPromptVars(
  source: { positivePrompt?: string; negativePrompt?: string; vars?: Record<string, unknown> },
  refineInputs: readonly WorkflowSlotDto[],
): Record<string, unknown> {
  const byName = new Map(refineInputs.map(s => [s.name, s]))
  const out: Record<string, unknown> = {}
  const srcVars = source.vars ?? {}

  const pos = source.positivePrompt?.trim()
    || (typeof srcVars.prompt === 'string' ? srcVars.prompt.trim() : '')
    || (typeof srcVars.positive === 'string' ? srcVars.positive.trim() : '')
    || (typeof srcVars.positive_prompt === 'string' ? srcVars.positive_prompt.trim() : '')
  if (pos) {
    for (const key of ['prompt', 'positive', 'positive_prompt']) {
      if (byName.has(key)) {
        out[key] = pos
        break
      }
    }
  }

  const neg = source.negativePrompt?.trim()
    || (typeof srcVars.negative_prompt === 'string' ? srcVars.negative_prompt.trim() : '')
    || (typeof srcVars.negative === 'string' ? srcVars.negative.trim() : '')
  if (neg) {
    for (const key of ['negative_prompt', 'negative']) {
      if (byName.has(key)) {
        out[key] = neg
        break
      }
    }
  }

  return out
}

export function pickBestVlmCandidate(
  candidates: readonly PipelineDraftCandidateDto[],
): PipelineDraftCandidateDto | null {
  const eligible = candidates.filter(
    c => c.vlmVerdict !== 'fail' && typeof c.vlmScore === 'number' && Number.isFinite(c.vlmScore),
  )
  if (eligible.length === 0) return null
  eligible.sort((a, b) => (b.vlmScore ?? 0) - (a.vlmScore ?? 0))
  return eligible[0] ?? null
}

export function checkSkillGateForToolPipeline(
  workbench: WorkbenchService,
  opts: { sessionId: string; contextEpoch?: number; workflowId: string; ack?: string },
): void {
  const skillGate = workbench.runtime?.skillGate
  if (!skillGate || typeof skillGate.check !== 'function') return
  const workflowsDir = workbench.runtime?.workflowsDir
  const entry = workflowsDir ? readEntry(workflowsDir, opts.workflowId) : null
  const gateCheck = skillGate.check({
    mode: 'with-skill',
    sessionId: opts.sessionId,
    ...(opts.contextEpoch !== undefined ? { contextEpoch: opts.contextEpoch } : {}),
    workflowId: opts.workflowId,
    currentHash: entry?.skill?.hash,
    ...(opts.ack ? { ack: opts.ack } : {}),
    ...(entry?.skill?.ack ? { expectedAck: entry.skill.ack } : {}),
  })
  if (!gateCheck.allowed) {
    throw new BadRequestException({
      code: gateCheck.code ?? 'workflow_skill_unread',
      workflowId: opts.workflowId,
      message: gateCheck.message || `请先调用 comfyui_workflow(action="inspect", workflowId="${opts.workflowId}", section="skill") 阅读工作流说明后再启动流水线`,
      recommendedInspect: { workflowId: opts.workflowId, section: 'skill' },
    })
  }
}

export function prepareSkillGateForPipeline(
  workbench: WorkbenchService,
  syntheticSessionId: string,
  workflowId: string,
): string | undefined {
  const workflowsDir = workbench.runtime?.workflowsDir
  const entry = workflowsDir ? readEntry(workflowsDir, workflowId) : null
  const skillGate = workbench.runtime?.skillGate
  if (skillGate && typeof skillGate.markRead === 'function') {
    skillGate.markRead(syntheticSessionId, workflowId, entry?.skill?.hash)
  }
  return entry?.skill?.ack
}

export function extractSeedLabel(vars: Record<string, unknown> | null | undefined): string | undefined {
  if (!vars) return undefined
  for (const key of ['seed', 'noise_seed', 'random_seed']) {
    const v = vars[key]
    if (typeof v === 'number' && Number.isFinite(v)) return String(v)
    if (typeof v === 'string' && v.trim()) return v.trim()
  }
  return undefined
}

export function abortControllerMapForConversation(
  map: Map<string, { conversationId: string; controller: AbortController }>,
  conversationId: string,
): void {
  for (const [pid, item] of map.entries()) {
    if (item.conversationId === conversationId) {
      item.controller.abort()
      map.delete(pid)
    }
  }
}

export function abortAndDeleteController(
  map: Map<string, { conversationId: string; controller: AbortController }>,
  pipelineId: string,
): void {
  const entry = map.get(pipelineId)
  if (entry) {
    entry.controller.abort()
    map.delete(pipelineId)
  }
}
