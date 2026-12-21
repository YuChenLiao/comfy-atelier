import crypto from 'node:crypto'
import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common'
import type { OnApplicationBootstrap, OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import { and, desc, eq, inArray } from 'drizzle-orm'
import type { AdvancePipelineInput, AssetItemDto, PipelinePickMode, PipelineRunDto, PipelineStatus, StartPipelineInput } from '@atelier/shared'
import { AssetsService } from '../assets/assets.service.js'
import { DRIZZLE } from '../database/database.module.js'
import type { AtelierDb } from '../database/database.module.js'
import { conversations, pipelineRuns } from '../database/schema.js'
import { ConversationEventBus } from '../events/conversation-event-bus.service.js'
import { assertUuid } from '../http-security.js'
import { resolveAuthorizedRunArtifactImage } from '../vision/vlm-critique-helpers.js'
import { VlmCritiqueService } from '../vision/vlm-critique.service.js'
import { RunSyncService } from '../workbench/run-sync.service.js'
import { WorkbenchService } from '../workbench/workbench.service.js'
import { WorkflowsService } from '../workflows/workflows.service.js'
import { ensurePickedAssetForAgent, registerPipelineRuns, submitDeterministicRefineRun, submitPipelineDrafts } from './pipeline-executor.js'
import {
  abortAndDeleteController,
  abortControllerMapForConversation,
  checkSkillGateForToolPipeline,
  extractSidecarPromptVars,
  normalizeRefineConfig,
  resolveRefineImageSlot,
  toPipelineRunDto,
  validatePipelineVars,
} from './pipeline-helpers.js'
import { runCheckPipelineProgress, runStartupReconcilePipelines } from './pipeline-progress.js'

const MAX_DRAFT_COUNT = 8

export interface PipelineAgentRefineRequest {
  pipelineId: string
  conversationId: string
  turnId: string
  signal: AbortSignal
  pipeline: PipelineRunDto
  pickedPath: string
  pickedAsset?: AssetItemDto | null
  instruction?: string
  releaseLock: () => void
  onRefineRunSubmitted: (promptId: string) => Promise<void>
  onFinished: (outcome: { submittedPromptId?: string; aborted?: boolean; error?: string }) => Promise<void>
}

export interface PipelineAgentBridge {
  isLocked: (conversationId: string) => boolean
  tryAcquire: (conversationId: string, turnId: string, abortController: AbortController) => (() => void) | null
  onLockRelease: (listener: (conversationId: string) => void) => () => void
  runRefineTurn: (req: PipelineAgentRefineRequest) => void
}

interface DeferredAgentRefine {
  pipelineId: string
  conversationId: string
  input: AdvancePipelineInput
}

@Injectable()
export class PipelinesService implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(PipelinesService.name)
  private readonly queues = new Map<string, Promise<void>>()
  private readonly scoringControllers = new Map<string, { conversationId: string; controller: AbortController }>()
  private readonly agentRefineControllers = new Map<string, { conversationId: string; controller: AbortController }>()
  private readonly deferredAgentRefines = new Map<string, DeferredAgentRefine>()
  private unsubscribeRunSettled: (() => void) | null = null
  private unsubscribeLockRelease: (() => void) | null = null
  private agentBridge: PipelineAgentBridge | null = null
  private destroyed = false

  constructor(
    @Inject(DRIZZLE) private readonly db: AtelierDb,
    @Inject(WorkbenchService) private readonly workbench: WorkbenchService,
    @Inject(RunSyncService) private readonly runSync: RunSyncService,
    @Inject(WorkflowsService) private readonly workflows: WorkflowsService,
    @Optional() @Inject(AssetsService) private readonly assets?: AssetsService,
    @Optional() @Inject(VlmCritiqueService) private readonly vision?: VlmCritiqueService,
    @Optional() @Inject(ConversationEventBus) private readonly eventBus?: ConversationEventBus,
  ) {}

  registerAgentBridge(bridge: PipelineAgentBridge): void {
    this.unsubscribeLockRelease?.()
    this.agentBridge = bridge
    this.unsubscribeLockRelease = bridge.onLockRelease(conversationId => {
      if (this.destroyed) return
      void this.flushDeferredForConversation(conversationId)
    })
  }

  onModuleInit(): void {
    this.unsubscribeRunSettled = this.runSync.onRunSettled(async row => {
      if (this.destroyed) return
      await this.handleRunSettled(row.promptId)
    })
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.runSync.whenStartupReconciled()
    if (!this.destroyed) await this.reconcilePipelinesOnStartup()
  }

  async onModuleDestroy(): Promise<void> {
    this.destroyed = true
    this.unsubscribeRunSettled?.()
    this.unsubscribeRunSettled = null
    this.unsubscribeLockRelease?.()
    this.unsubscribeLockRelease = null
    for (const item of this.scoringControllers.values()) item.controller.abort()
    this.scoringControllers.clear()
    for (const item of this.agentRefineControllers.values()) item.controller.abort()
    this.agentRefineControllers.clear()
    this.deferredAgentRefines.clear()
    if (this.queues.size > 0) {
      await Promise.race([
        Promise.allSettled([...this.queues.values()]),
        new Promise(resolve => setTimeout(resolve, 3000)),
      ])
    }
  }

  private execDeps() {
    return { db: this.db, workbench: this.workbench, runSync: this.runSync, eventBus: this.eventBus }
  }

  private serialize<T>(pipelineId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(pipelineId) ?? Promise.resolve()
    const run = prev.catch(() => undefined).then(fn)
    const tail = run.then(() => undefined, () => undefined)
    this.queues.set(pipelineId, tail)
    void tail.finally(() => {
      if (this.queues.get(pipelineId) === tail) this.queues.delete(pipelineId)
    })
    return run
  }

  private publish(row: typeof pipelineRuns.$inferSelect): PipelineRunDto {
    const dto = toPipelineRunDto(row)
    this.eventBus?.publish(row.conversationId, {
      type: 'pipeline_updated',
      conversationId: row.conversationId,
      pipeline: dto,
    })
    return dto
  }

  async listByConversation(conversationId: string): Promise<PipelineRunDto[]> {
    assertUuid(conversationId, 'conversationId')
    const rows = await this.db.select().from(pipelineRuns).where(eq(pipelineRuns.conversationId, conversationId)).orderBy(desc(pipelineRuns.createdAt)).limit(200)
    return rows.map(toPipelineRunDto)
  }

  async hasForConversation(conversationId: string): Promise<boolean> {
    const rows = await this.db.select({ id: pipelineRuns.id }).from(pipelineRuns).where(eq(pipelineRuns.conversationId, conversationId)).limit(1)
    return rows.length > 0
  }

  async getById(pipelineId: string): Promise<PipelineRunDto> {
    assertUuid(pipelineId, 'pipelineId')
    const [row] = await this.db.select().from(pipelineRuns).where(eq(pipelineRuns.id, pipelineId))
    if (!row) throw new NotFoundException(`找不到流水线：${pipelineId}`)
    return toPipelineRunDto(row)
  }

  async startPipeline(
    input: StartPipelineInput,
    opts?: { source?: 'http' | 'tool'; contextEpoch?: number; draftSkillAck?: string; refineSkillAck?: string },
  ): Promise<PipelineRunDto> {
    assertUuid(input?.conversationId, 'conversationId')
    const [conv] = await this.db.select({ id: conversations.id }).from(conversations).where(eq(conversations.id, input.conversationId))
    if (!conv) throw new NotFoundException('会话不存在')

    if (input.title !== undefined && typeof input.title !== 'string') {
      throw new BadRequestException('title 必须是字符串')
    }
    if (input.pickMode !== undefined && input.pickMode !== 'manual' && input.pickMode !== 'auto_vlm') {
      throw new BadRequestException(`无效的挑图模式：${String(input.pickMode)}（仅支持 manual 或 auto_vlm）`)
    }
    const draftWorkflowId = typeof input.draftWorkflowId === 'string' ? input.draftWorkflowId.trim() : ''
    if (!draftWorkflowId) throw new BadRequestException('必须指定草图阶段工作流 draftWorkflowId')
    const draftSurface = await this.workflows.getDetail(draftWorkflowId)
    if (draftSurface.enabled === false) throw new BadRequestException(`草图工作流「${draftWorkflowId}」当前未启用`)

    const draftCount = typeof input.draftCount === 'number' && Number.isFinite(input.draftCount)
      ? Math.floor(input.draftCount)
      : 4
    if (draftCount < 1 || draftCount > MAX_DRAFT_COUNT) {
      throw new BadRequestException(`draftCount 必须在 1 到 ${MAX_DRAFT_COUNT} 之间`)
    }

    const pickMode: PipelinePickMode = input.pickMode ?? 'manual'
    const refineConfig = normalizeRefineConfig(input.refine)
    if (refineConfig.mode === 'deterministic' && refineConfig.workflowId) {
      const refSurface = await this.workflows.getDetail(refineConfig.workflowId)
      if (refSurface.enabled === false) throw new BadRequestException(`精修工作流「${refineConfig.workflowId}」当前未启用`)
      resolveRefineImageSlot(refSurface.inputs, refineConfig.imageVarKey)
      if (refineConfig.vars) validatePipelineVars(refineConfig.vars, refSurface.inputs, this.workbench)
    }

    if (opts?.source === 'tool') {
      checkSkillGateForToolPipeline(this.workbench, { sessionId: input.conversationId, contextEpoch: opts.contextEpoch, workflowId: draftWorkflowId, ack: opts.draftSkillAck })
      if (refineConfig.mode === 'deterministic' && refineConfig.workflowId) {
        checkSkillGateForToolPipeline(this.workbench, { sessionId: input.conversationId, contextEpoch: opts.contextEpoch, workflowId: refineConfig.workflowId, ack: opts.refineSkillAck })
      }
    }

    const rawDraftVars = input.draftVars && typeof input.draftVars === 'object' && !Array.isArray(input.draftVars) ? input.draftVars : {}
    const validatedDraftVars = validatePipelineVars(rawDraftVars, draftSurface.inputs, this.workbench)
    const pipelineId = crypto.randomUUID()
    const { promptIds, varsByPromptId, artifactsByPromptId } = await submitPipelineDrafts(this.execDeps(), {
      pipelineId, conversationId: input.conversationId, draftWorkflowId, draftSurface, draftCount, validatedDraftVars,
    })

    const effectiveCount = promptIds.length
    const title = (input.title?.trim() || `${draftSurface.title || draftWorkflowId} · ${effectiveCount}张草图流水线`).slice(0, 120)
    const partialWarning = effectiveCount < draftCount ? `草图批次仅成功提交 ${effectiveCount}/${draftCount} 张` : null
    let inserted: typeof pipelineRuns.$inferSelect | undefined
    try {
      const [row] = await this.db.insert(pipelineRuns).values({
        id: pipelineId, conversationId: input.conversationId, title, status: 'drafting', pickMode,
        draftWorkflowId, draftCount: effectiveCount, draftVars: validatedDraftVars, draftPromptIds: promptIds,
        candidates: [], refineConfig, error: partialWarning,
      }).returning()
      inserted = row
    } catch (err) {
      for (const pid of promptIds) await this.runSync.cancelRun(pid).catch(() => undefined)
      throw err
    }

    await registerPipelineRuns(this.execDeps(), {
      conversationId: input.conversationId, pipelineId, stage: 'draft', workflowId: draftWorkflowId,
      workflowHash: draftSurface.workflowHash ?? null,
      entries: promptIds.map(pid => ({ promptId: pid, vars: varsByPromptId.get(pid) ?? validatedDraftVars, artifacts: artifactsByPromptId.get(pid) })),
    })
    this.publish(inserted!)
    this.logger.log(`Pipeline started (${opts?.source ?? 'http'}): id=${pipelineId} drafts=${promptIds.length}`)
    await this.checkPipelineProgress(pipelineId)
    return this.getById(pipelineId)
  }

  async advancePipeline(
    pipelineId: string,
    input: AdvancePipelineInput,
    opts?: { fromAutoVlm?: boolean },
  ): Promise<PipelineRunDto> {
    assertUuid(pipelineId, 'pipelineId')
    const dto = await this.serialize(pipelineId, () => this.advancePipelineUnlocked(pipelineId, input, opts))
    if (dto.status === 'refining' && dto.refinePromptId) {
      await this.checkPipelineProgress(pipelineId)
      return this.getById(pipelineId)
    }
    return dto
  }

  private async advancePipelineUnlocked(
    pipelineId: string,
    input: AdvancePipelineInput,
    opts?: { fromAutoVlm?: boolean },
  ): Promise<PipelineRunDto> {
    const [row] = await this.db.select().from(pipelineRuns).where(eq(pipelineRuns.id, pipelineId))
    if (!row) throw new NotFoundException(`找不到流水线：${pipelineId}`)

    const expectedStatuses: PipelineStatus[] = opts?.fromAutoVlm ? ['scoring', 'awaiting_pick'] : ['awaiting_pick']
    if (!expectedStatuses.includes(row.status)) {
      throw new ConflictException(`当前流水线状态为 ${row.status}，无法推进精修`)
    }

    const pickedPromptId = typeof input?.promptId === 'string' ? input.promptId.trim() : ''
    if (!pickedPromptId || !row.draftPromptIds.includes(pickedPromptId)) {
      throw new BadRequestException('选中的 promptId 不属于当前流水线的草图批次')
    }

    const artifactIndex = typeof input.artifactIndex === 'number' && Number.isFinite(input.artifactIndex)
      ? Math.max(0, Math.floor(input.artifactIndex))
      : 0
    const resolved = await resolveAuthorizedRunArtifactImage(
      { workbench: this.workbench, assets: this.assets },
      { promptId: pickedPromptId, artifactIndex, preferAssetsLookup: true, requireFileExists: true },
    )
    if (!resolved.ok) throw new BadRequestException(resolved.message)

    const switchedWorkflow = input.refineWorkflowId !== undefined
      && input.refineWorkflowId.trim() !== ''
      && input.refineWorkflowId.trim() !== (row.refineConfig.workflowId ?? '')
    const baseRefine = switchedWorkflow
      ? { mode: row.refineConfig.mode, ...(row.refineConfig.instruction ? { instruction: row.refineConfig.instruction } : {}) }
      : row.refineConfig
    const nextRefine = normalizeRefineConfig({
      ...baseRefine,
      ...(input.refineMode !== undefined ? { mode: input.refineMode } : {}),
      ...(input.refineWorkflowId !== undefined ? { workflowId: input.refineWorkflowId } : {}),
      ...(input.imageVarKey !== undefined ? { imageVarKey: input.imageVarKey } : {}),
      ...(input.refineVars !== undefined ? { vars: input.refineVars } : {}),
      ...(input.instruction !== undefined ? { instruction: input.instruction } : {}),
    })

    if (nextRefine.mode === 'deterministic') {
      if (!nextRefine.workflowId) throw new BadRequestException('预设工作流直跑模式必须指定 refineWorkflowId')
      const refSurface = await this.workflows.getDetail(nextRefine.workflowId)
      if (refSurface.enabled === false) throw new BadRequestException(`精修工作流「${nextRefine.workflowId}」当前未启用`)
      const imageVarKey = resolveRefineImageSlot(refSurface.inputs, nextRefine.imageVarKey)
      const validatedRefineVars = validatePipelineVars(nextRefine.vars ?? {}, refSurface.inputs, this.workbench)
      const sidecarPromptVars = extractSidecarPromptVars(
        { positivePrompt: resolved.positivePrompt, negativePrompt: resolved.negativePrompt, vars: resolved.vars },
        refSurface.inputs,
      )
      const finalVars: Record<string, unknown> = {
        ...sidecarPromptVars,
        ...validatedRefineVars,
        [imageVarKey]: resolved.filePath,
      }
      const { promptId: refinePromptId, effectiveVars, artifacts: refineInlineArts } = await submitDeterministicRefineRun(this.execDeps(), {
        pipelineId, conversationId: row.conversationId, refineConfig: nextRefine, finalVars,
      })
      const [updated] = await this.db.update(pipelineRuns).set({
        status: 'refining', pickedPromptId, pickedArtifactIndex: artifactIndex, pickedAssetId: resolved.assetId ?? null,
        pickedPath: resolved.filePath, refineConfig: { ...nextRefine, imageVarKey }, refinePromptId, error: null, updatedAt: new Date(),
      }).where(and(eq(pipelineRuns.id, pipelineId), inArray(pipelineRuns.status, expectedStatuses))).returning()
      if (!updated) {
        await this.runSync.cancelRun(refinePromptId).catch(() => undefined)
        throw new ConflictException('流水线状态已变更，请刷新重试')
      }
      await registerPipelineRuns(this.execDeps(), {
        conversationId: row.conversationId, pipelineId, stage: 'refine', workflowId: nextRefine.workflowId,
        workflowHash: refSurface.workflowHash ?? null, entries: [{ promptId: refinePromptId, vars: effectiveVars, artifacts: refineInlineArts }],
      })
      return this.publish(updated)
    }

    if (!this.agentBridge) throw new BadRequestException('Agent 精修桥接未就绪')
    const pickedAsset = await ensurePickedAssetForAgent(this.db, this.assets, pickedPromptId, artifactIndex, resolved.assetId)
    const turnId = crypto.randomUUID()
    const abortController = new AbortController()
    const releaseLock = this.agentBridge.tryAcquire(row.conversationId, turnId, abortController)
    if (!releaseLock) {
      if (opts?.fromAutoVlm) {
        this.deferredAgentRefines.set(pipelineId, { pipelineId, conversationId: row.conversationId, input: { ...input, refineMode: 'agent' } })
        const [waiting] = await this.db.update(pipelineRuns).set({
          status: 'awaiting_pick', pickedPromptId, pickedArtifactIndex: artifactIndex,
          pickedAssetId: pickedAsset?.id ?? resolved.assetId ?? null, pickedPath: resolved.filePath,
          refineConfig: nextRefine, error: '当前会话正在回复中，等待本轮结束后自动移交 Agent 精修', updatedAt: new Date(),
        }).where(eq(pipelineRuns.id, pipelineId)).returning()
        return this.publish(waiting ?? row)
      }
      throw new ConflictException({ code: 'turn_in_progress', message: '当前会话正在生成回复，请等待完成后再移交 Agent 精修' })
    }

    const [updated] = await this.db.update(pipelineRuns).set({
      status: 'refining', pickedPromptId, pickedArtifactIndex: artifactIndex,
      pickedAssetId: pickedAsset?.id ?? resolved.assetId ?? null, pickedPath: resolved.filePath,
      refineConfig: nextRefine, refinePromptId: null, error: null, updatedAt: new Date(),
    }).where(and(eq(pipelineRuns.id, pipelineId), inArray(pipelineRuns.status, expectedStatuses))).returning()
    if (!updated) {
      releaseLock()
      throw new ConflictException('流水线状态已变更，请刷新重试')
    }

    this.agentRefineControllers.set(pipelineId, { conversationId: row.conversationId, controller: abortController })
    const dto = this.publish(updated)
    this.agentBridge.runRefineTurn({
      pipelineId, conversationId: row.conversationId, turnId, signal: abortController.signal, pipeline: dto,
      pickedPath: resolved.filePath, pickedAsset, instruction: nextRefine.instruction, releaseLock,
      onRefineRunSubmitted: async pid => { await this.attachRefineRun(pipelineId, pid) },
      onFinished: async outcome => { await this.handleAgentRefineFinished(pipelineId, outcome) },
    })
    return dto
  }

  async attachRefineRun(pipelineId: string, promptId: string): Promise<void> {
    let shouldCancelLate = false
    await this.serialize(pipelineId, async () => {
      const [row] = await this.db.select().from(pipelineRuns).where(eq(pipelineRuns.id, pipelineId))
      if (!row || row.status === 'cancelled') {
        shouldCancelLate = true
        return
      }
      if (row.status !== 'refining') return
      const [updated] = await this.db
        .update(pipelineRuns)
        .set({ refinePromptId: promptId, updatedAt: new Date() })
        .where(and(eq(pipelineRuns.id, pipelineId), eq(pipelineRuns.status, 'refining')))
        .returning()
      if (updated) this.publish(updated)
    })
    if (shouldCancelLate) {
      await this.runSync.cancelRun(promptId).catch(() => undefined)
      return
    }
    await this.checkPipelineProgress(pipelineId)
  }

  private async handleAgentRefineFinished(
    pipelineId: string,
    outcome: { submittedPromptId?: string; aborted?: boolean; error?: string },
  ): Promise<void> {
    this.agentRefineControllers.delete(pipelineId)
    await this.serialize(pipelineId, async () => {
      const [row] = await this.db.select().from(pipelineRuns).where(eq(pipelineRuns.id, pipelineId))
      if (!row || row.status !== 'refining') return
      if (outcome.submittedPromptId || row.refinePromptId) {
        if (!row.refinePromptId && outcome.submittedPromptId) {
          const [attached] = await this.db.update(pipelineRuns)
            .set({ refinePromptId: outcome.submittedPromptId, updatedAt: new Date() })
            .where(eq(pipelineRuns.id, pipelineId)).returning()
          if (attached) this.publish(attached)
        }
        return
      }
      const nextStatus: PipelineStatus = outcome.error && !outcome.aborted ? 'failed' : 'awaiting_pick'
      const msg = outcome.aborted
        ? '精修回合已中止，已退回选图阶段，可重新选择继续'
        : (outcome.error ?? 'Agent 未在本回合提交精修任务，已退回选图阶段，可重新选择或切换预设工作流直跑')
      const [reverted] = await this.db.update(pipelineRuns).set({
        status: nextStatus, error: msg, updatedAt: new Date(),
        ...(nextStatus === 'failed' ? { finishedAt: new Date() } : {}),
      }).where(eq(pipelineRuns.id, pipelineId)).returning()
      if (reverted) this.publish(reverted)
    })
    await this.checkPipelineProgress(pipelineId)
  }

  async cancelPipeline(pipelineId: string): Promise<PipelineRunDto> {
    assertUuid(pipelineId, 'pipelineId')
    this.deferredAgentRefines.delete(pipelineId)
    abortAndDeleteController(this.scoringControllers, pipelineId)
    abortAndDeleteController(this.agentRefineControllers, pipelineId)
    return this.serialize(pipelineId, async () => {
      const [row] = await this.db.select().from(pipelineRuns).where(eq(pipelineRuns.id, pipelineId))
      if (!row) throw new NotFoundException(`找不到流水线：${pipelineId}`)
      if (row.status === 'done' || row.status === 'cancelled' || row.status === 'failed') return toPipelineRunDto(row)
      const [updated] = await this.db.update(pipelineRuns)
        .set({ status: 'cancelled', error: '流水线已被用户取消', updatedAt: new Date(), finishedAt: new Date() })
        .where(eq(pipelineRuns.id, pipelineId)).returning()
      for (const pid of [...row.draftPromptIds, ...(row.refinePromptId ? [row.refinePromptId] : [])]) {
        await this.runSync.cancelRun(pid).catch(() => undefined)
      }
      return this.publish(updated ?? row)
    })
  }

  discardConversation(conversationId: string): void {
    for (const [pid, item] of this.deferredAgentRefines.entries()) {
      if (item.conversationId === conversationId) this.deferredAgentRefines.delete(pid)
    }
    abortControllerMapForConversation(this.scoringControllers, conversationId)
    abortControllerMapForConversation(this.agentRefineControllers, conversationId)
  }

  private async flushDeferredForConversation(conversationId: string): Promise<void> {
    for (const [pipelineId, deferred] of [...this.deferredAgentRefines.entries()]) {
      if (deferred.conversationId !== conversationId) continue
      if (this.agentBridge?.isLocked(conversationId)) return
      this.deferredAgentRefines.delete(pipelineId)
      try {
        await this.advancePipeline(pipelineId, deferred.input, { fromAutoVlm: true })
      } catch (err) {
        this.logger.warn(`Deferred pipeline refine failed (${pipelineId}): ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }

  private async handleRunSettled(promptId: string): Promise<void> {
    await this.runSync.whenStartupReconciled()
    if (this.destroyed) return
    const activeRows = await this.db
      .select()
      .from(pipelineRuns)
      .where(inArray(pipelineRuns.status, ['drafting', 'refining']))
    for (const row of activeRows) {
      if (row.draftPromptIds.includes(promptId) || row.refinePromptId === promptId) {
        await this.checkPipelineProgress(row.id)
      }
    }
  }

  private progressDeps() {
    return {
      db: this.db,
      assets: this.assets,
      vision: this.vision,
      scoringControllers: this.scoringControllers,
      isAgentRefineActive: (id: string) => this.agentRefineControllers.has(id),
      serialize: <T>(id: string, fn: () => Promise<T>) => this.serialize(id, fn),
      publish: (row: typeof pipelineRuns.$inferSelect) => this.publish(row),
      advanceFromAutoVlm: (id: string, input: AdvancePipelineInput) =>
        this.advancePipeline(id, input, { fromAutoVlm: true }),
    }
  }

  async checkPipelineProgress(pipelineId: string): Promise<void> {
    await runCheckPipelineProgress(this.progressDeps(), pipelineId)
  }

  async reconcilePipelinesOnStartup(): Promise<void> {
    await runStartupReconcilePipelines(this.progressDeps())
  }
}
