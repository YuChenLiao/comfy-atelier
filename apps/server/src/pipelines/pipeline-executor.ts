import { BadRequestException } from '@nestjs/common'
import type {
  AssetItemDto,
  PipelineDraftCandidateDto,
  PipelineRefineConfigDto,
  RunArtifact,
  WorkflowSurfaceDto,
} from '@atelier/shared'
import { normalizeRunArtifacts } from '../workbench/run-state.js'
import type { AssetsService } from '../assets/assets.service.js'
import { eq } from 'drizzle-orm'
import type { AtelierDb } from '../database/database.module.js'
import { generationRuns } from '../database/schema.js'
import type { ConversationEventBus } from '../events/conversation-event-bus.service.js'
import type { VlmCritiqueService } from '../vision/vlm-critique.service.js'
import { upsertAndRegisterRun } from '../workbench/run-persistence.js'
import type { RunSyncService } from '../workbench/run-sync.service.js'
import type { WorkbenchService } from '../workbench/workbench.service.js'
import {
  buildDraftBatchRuns,
  detectSeedSlotName,
  prepareSkillGateForPipeline,
} from './pipeline-helpers.js'

export interface PipelineExecDeps {
  db: AtelierDb
  workbench: WorkbenchService
  runSync: RunSyncService
  eventBus?: ConversationEventBus
}

export async function submitPipelineDrafts(
  deps: PipelineExecDeps,
  opts: {
    pipelineId: string
    conversationId: string
    draftWorkflowId: string
    draftSurface: WorkflowSurfaceDto
    draftCount: number
    validatedDraftVars: Record<string, unknown>
  },
): Promise<{
  promptIds: string[]
  varsByPromptId: Map<string, Record<string, unknown>>
  artifactsByPromptId: Map<string, RunArtifact[]>
}> {
  const { pipelineId, conversationId, draftWorkflowId, draftSurface, draftCount, validatedDraftVars } = opts
  const syntheticSessionId = `pipeline:${pipelineId}`
  const skillAck = prepareSkillGateForPipeline(deps.workbench, syntheticSessionId, draftWorkflowId)
  const seedSlotName = detectSeedSlotName(draftSurface.inputs)
  const callId = `pipeline-draft-${pipelineId.slice(0, 8)}`
  deps.runSync.registerCallConversation(callId, conversationId)

  const varsByPromptId = new Map<string, Record<string, unknown>>()
  const artifactsByPromptId = new Map<string, RunArtifact[]>()
  let promptIds: string[] = []
  try {
    const tools = deps.workbench.getTools()
    if (draftCount === 1) {
      const runTool = tools.find(t => t.name === 'comfyui_run')
      if (!runTool) throw new BadRequestException('comfyui_run 工具不可用')
      const res = (await runTool.execute(
        {
          workflow: { id: draftWorkflowId, ...(skillAck ? { skillAck } : {}) },
          vars: validatedDraftVars,
          wait: false,
        },
        { callId, sessionId: syntheticSessionId, outputDir: deps.workbench.outputDir },
      )) as Record<string, unknown>
      const pid = typeof res?.promptId === 'string' ? res.promptId.trim() : ''
      if (!pid || res?.ok === false) {
        if (pid) await deps.runSync.cancelRun(pid).catch(() => undefined)
        throw new BadRequestException(
          typeof res?.error === 'string' ? res.error : typeof res?.message === 'string' ? res.message : '提交草图任务失败',
        )
      }
      promptIds = [pid]
      varsByPromptId.set(pid, (res.effectiveVars as Record<string, unknown>) ?? validatedDraftVars)
      const inlineArts = normalizeRunArtifacts(res.artifacts)
      if (inlineArts.length > 0) artifactsByPromptId.set(pid, inlineArts)
    } else {
      const batchTool = tools.find(t => t.name === 'comfyui_run_batch')
      if (!batchTool) throw new BadRequestException('comfyui_run_batch 工具不可用')
      const batchRuns = buildDraftBatchRuns(draftCount, seedSlotName)
      const res = (await batchTool.execute(
        {
          workflow: { id: draftWorkflowId, ...(skillAck ? { skillAck } : {}) },
          vars: validatedDraftVars,
          runs: batchRuns,
          wait: false,
        },
        { callId, sessionId: syntheticSessionId, outputDir: deps.workbench.outputDir },
      )) as {
        ok?: boolean
        promptIds?: unknown
        results?: Array<{ promptId?: string; effectiveVars?: Record<string, unknown>; artifacts?: unknown; error?: string }>
        error?: string
        message?: string
      }
      const ids = Array.isArray(res?.promptIds)
        ? res.promptIds.filter((x): x is string => typeof x === 'string' && x.trim() !== '')
        : []
      if (ids.length === 0 || res?.ok === false) {
        for (const pid of ids) await deps.runSync.cancelRun(pid).catch(() => undefined)
        const firstErr = res?.results?.find(r => r.error)?.error ?? res?.error ?? res?.message ?? '批量提交草图任务失败'
        throw new BadRequestException(firstErr)
      }
      promptIds = ids
      for (const item of res?.results ?? []) {
        if (item.promptId) {
          varsByPromptId.set(item.promptId, item.effectiveVars ?? validatedDraftVars)
          const inlineArts = normalizeRunArtifacts(item.artifacts)
          if (inlineArts.length > 0) artifactsByPromptId.set(item.promptId, inlineArts)
        }
      }
    }
  } finally {
    deps.runSync.unregisterCallConversation(callId)
  }
  return { promptIds, varsByPromptId, artifactsByPromptId }
}

export async function submitDeterministicRefineRun(
  deps: PipelineExecDeps,
  opts: {
    pipelineId: string
    conversationId: string
    refineConfig: PipelineRefineConfigDto
    finalVars: Record<string, unknown>
  },
): Promise<{ promptId: string; effectiveVars: Record<string, unknown>; artifacts: RunArtifact[] }> {
  const { pipelineId, conversationId, refineConfig, finalVars } = opts
  const workflowId = refineConfig.workflowId!
  const syntheticSessionId = `pipeline:${pipelineId}`
  const skillAck = prepareSkillGateForPipeline(deps.workbench, syntheticSessionId, workflowId)
  const callId = `pipeline-refine-${pipelineId.slice(0, 8)}`
  deps.runSync.registerCallConversation(callId, conversationId)

  try {
    const runTool = deps.workbench.getTools().find(t => t.name === 'comfyui_run')
    if (!runTool) throw new BadRequestException('comfyui_run 工具不可用')
    const res = (await runTool.execute(
      {
        workflow: { id: workflowId, ...(skillAck ? { skillAck } : {}) },
        vars: finalVars,
        wait: false,
      },
      { callId, sessionId: syntheticSessionId, outputDir: deps.workbench.outputDir },
    )) as Record<string, unknown>
    const promptId = typeof res?.promptId === 'string' ? res.promptId.trim() : ''
    if (!promptId || res?.ok === false) {
      if (promptId) await deps.runSync.cancelRun(promptId).catch(() => undefined)
      throw new BadRequestException(
        typeof res?.error === 'string' ? res.error : typeof res?.message === 'string' ? res.message : '提交精修任务失败',
      )
    }
    const effectiveVars = res.effectiveVars && typeof res.effectiveVars === 'object'
      ? (res.effectiveVars as Record<string, unknown>)
      : finalVars
    return { promptId, effectiveVars, artifacts: normalizeRunArtifacts(res.artifacts) }
  } finally {
    deps.runSync.unregisterCallConversation(callId)
  }
}

export async function registerPipelineRuns(
  deps: PipelineExecDeps,
  opts: {
    conversationId: string
    pipelineId: string
    stage: 'draft' | 'refine'
    workflowId: string
    workflowHash: string | null
    entries: Array<{ promptId: string; vars: Record<string, unknown>; artifacts?: RunArtifact[] }>
  },
): Promise<void> {
  const emit = deps.eventBus
    ? (ev: Parameters<ConversationEventBus['publish']>[1]) => deps.eventBus!.publish(opts.conversationId, ev)
    : undefined
  for (const item of opts.entries) {
    await upsertAndRegisterRun(
      {
        db: deps.db,
        workbench: deps.workbench,
        emit,
        onRunRegistered: (p, c) => deps.runSync.onRunRegistered(p, c),
      },
      {
        promptId: item.promptId,
        conversationId: opts.conversationId,
        messageId: null,
        toolCallId: `pipeline:${opts.pipelineId}:${opts.stage}`,
        workflowId: opts.workflowId,
        workflowHash: opts.workflowHash,
        vars: item.vars,
        artifacts: item.artifacts ?? [],
      },
    )
  }
}

export async function scoreCandidatesWithVlm(
  vision: VlmCritiqueService,
  candidates: readonly PipelineDraftCandidateDto[],
  signal: AbortSignal,
  maxCandidates = 8,
): Promise<PipelineDraftCandidateDto[]> {
  const scored: PipelineDraftCandidateDto[] = []
  for (const cand of candidates.slice(0, maxCandidates)) {
    if (signal.aborted) break
    try {
      const res = await vision.critiqueImage({
        promptId: cand.promptId,
        artifactIndex: cand.artifactIndex,
        signal,
      })
      scored.push({
        ...cand,
        vlmVerdict: res.programmatic.verdict,
        ...(res.vlm ? { vlmScore: res.vlm.overallScore, vlmSummary: res.vlm.summary } : {}),
        ...(res.degradedReason ? { vlmDegradedReason: res.degradedReason } : {}),
      })
    } catch (err) {
      scored.push({
        ...cand,
        vlmDegradedReason: err instanceof Error ? err.message : String(err),
      })
    }
  }
  return scored
}

export async function ensurePickedAssetForAgent(
  db: AtelierDb,
  assets: AssetsService | undefined,
  pickedPromptId: string,
  artifactIndex: number,
  resolvedAssetId?: string,
): Promise<AssetItemDto | null> {
  if (!assets) return null
  if (resolvedAssetId) {
    const hit = await assets.getById(resolvedAssetId).catch(() => null)
    if (hit) return hit
  }
  const [runRow] = await db.select().from(generationRuns).where(eq(generationRuns.promptId, pickedPromptId))
  if (runRow) {
    await assets.ingestFromRun(runRow).catch(() => undefined)
    const list = await assets.listByPromptId(pickedPromptId).catch(() => [])
    return list[artifactIndex] ?? list[0] ?? null
  }
  return null
}
