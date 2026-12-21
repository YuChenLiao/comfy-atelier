import { and, eq, inArray } from 'drizzle-orm'
import type {
  AdvancePipelineInput,
  PipelineDraftCandidateDto,
  PipelineRunDto,
  PipelineStatus,
  RunArtifact,
} from '@atelier/shared'
import type { AssetsService } from '../assets/assets.service.js'
import type { AtelierDb } from '../database/database.module.js'
import { generationRuns, pipelineRuns } from '../database/schema.js'
import type { VlmCritiqueService } from '../vision/vlm-critique.service.js'
import { scoreCandidatesWithVlm } from './pipeline-executor.js'
import { extractSeedLabel, pickBestVlmCandidate } from './pipeline-helpers.js'

const TERMINAL_RUN_STATES = new Set(['done', 'failed', 'cancelled'])
const ACTIVE_PIPELINE_STATUSES: PipelineStatus[] = ['drafting', 'scoring', 'awaiting_pick', 'refining']
const MAX_DRAFT_COUNT = 8

export interface PipelineProgressDeps {
  db: AtelierDb
  assets?: AssetsService
  vision?: VlmCritiqueService
  scoringControllers: Map<string, { conversationId: string; controller: AbortController }>
  isAgentRefineActive: (pipelineId: string) => boolean
  serialize: <T>(pipelineId: string, fn: () => Promise<T>) => Promise<T>
  publish: (row: typeof pipelineRuns.$inferSelect) => PipelineRunDto
  advanceFromAutoVlm: (pipelineId: string, input: AdvancePipelineInput) => Promise<PipelineRunDto>
}

export async function runCheckPipelineProgress(
  deps: PipelineProgressDeps,
  pipelineId: string,
): Promise<void> {
  let shouldScore = false
  await deps.serialize(pipelineId, async () => {
    const [row] = await deps.db.select().from(pipelineRuns).where(eq(pipelineRuns.id, pipelineId))
    if (!row) return

    if (row.status === 'drafting') {
      const runs = row.draftPromptIds.length > 0
        ? await deps.db.select().from(generationRuns).where(inArray(generationRuns.promptId, row.draftPromptIds))
        : []
      const byId = new Map(runs.map(r => [r.promptId, r]))
      const allTerminal = row.draftPromptIds.length > 0
        && row.draftPromptIds.every(pid => {
          const st = byId.get(pid)?.state
          return st !== undefined && TERMINAL_RUN_STATES.has(st)
        })
      if (!allTerminal) return

      const candidates: PipelineDraftCandidateDto[] = []
      for (const pid of row.draftPromptIds) {
        const r = byId.get(pid)
        if (!r || r.state !== 'done' || !r.artifacts || r.artifacts.length === 0) continue
        let assetList = deps.assets ? await deps.assets.listByPromptId(pid).catch(() => []) : []
        if (deps.assets && assetList.length === 0) {
          await deps.assets.ingestFromRun(r).catch(() => undefined)
          assetList = await deps.assets.listByPromptId(pid).catch(() => [])
        }
        r.artifacts.forEach((art, idx) => {
          const matchedAsset = assetList.find(a => a.filePath === art.path) ?? assetList[idx]
          candidates.push({
            promptId: pid,
            artifactIndex: idx,
            path: art.path,
            ...(matchedAsset ? { assetId: matchedAsset.id } : {}),
            ...(art.width !== undefined ? { width: art.width } : {}),
            ...(art.height !== undefined ? { height: art.height } : {}),
            ...(extractSeedLabel(r.vars) ? { seed: extractSeedLabel(r.vars) } : {}),
          })
        })
      }

      if (candidates.length === 0) {
        const [failed] = await deps.db
          .update(pipelineRuns)
          .set({
            status: 'failed',
            candidates: [],
            error: '草图批次全部失败或未产出有效图像',
            updatedAt: new Date(),
            finishedAt: new Date(),
          })
          .where(and(eq(pipelineRuns.id, pipelineId), eq(pipelineRuns.status, 'drafting')))
          .returning()
        if (failed) deps.publish(failed)
        return
      }

      const nextStatus: PipelineStatus = row.pickMode === 'auto_vlm' && deps.vision ? 'scoring' : 'awaiting_pick'
      const [updated] = await deps.db
        .update(pipelineRuns)
        .set({ status: nextStatus, candidates, error: null, updatedAt: new Date() })
        .where(and(eq(pipelineRuns.id, pipelineId), eq(pipelineRuns.status, 'drafting')))
        .returning()
      if (updated) {
        deps.publish(updated)
        if (nextStatus === 'scoring') shouldScore = true
      }
      return
    }

    if (row.status === 'refining' && row.refinePromptId) {
      const [run] = await deps.db
        .select()
        .from(generationRuns)
        .where(eq(generationRuns.promptId, row.refinePromptId))
      if (!run || !TERMINAL_RUN_STATES.has(run.state)) return
      if (run.state === 'done' && run.artifacts.length > 0) {
        const [doneRow] = await deps.db
          .update(pipelineRuns)
          .set({
            status: 'done',
            refineArtifacts: run.artifacts as RunArtifact[],
            error: null,
            updatedAt: new Date(),
            finishedAt: new Date(),
          })
          .where(and(eq(pipelineRuns.id, pipelineId), eq(pipelineRuns.status, 'refining')))
          .returning()
        if (doneRow) deps.publish(doneRow)
      } else if (!deps.isAgentRefineActive(pipelineId)) {
        const [failed] = await deps.db
          .update(pipelineRuns)
          .set({
            status: 'failed',
            error: run.error?.message || `精修任务结束于状态 ${run.state}`,
            updatedAt: new Date(),
            finishedAt: new Date(),
          })
          .where(and(eq(pipelineRuns.id, pipelineId), eq(pipelineRuns.status, 'refining')))
          .returning()
        if (failed) deps.publish(failed)
      }
    }
  })

  if (shouldScore) {
    void runAutoVlmScoringPhase(deps, pipelineId).catch(() => undefined)
  }
}

async function runAutoVlmScoringPhase(
  deps: PipelineProgressDeps,
  pipelineId: string,
): Promise<void> {
  if (!deps.vision) return
  const [row] = await deps.db.select().from(pipelineRuns).where(eq(pipelineRuns.id, pipelineId))
  if (!row || row.status !== 'scoring') return
  const ctrl = new AbortController()
  deps.scoringControllers.set(pipelineId, { conversationId: row.conversationId, controller: ctrl })
  try {
    if (ctrl.signal.aborted) return

    const scored = await scoreCandidatesWithVlm(deps.vision, row.candidates, ctrl.signal, MAX_DRAFT_COUNT)
    if (ctrl.signal.aborted) return

    const [persisted] = await deps.db
      .update(pipelineRuns)
      .set({ candidates: scored, updatedAt: new Date() })
      .where(and(eq(pipelineRuns.id, pipelineId), eq(pipelineRuns.status, 'scoring')))
      .returning()
    if (!persisted) return
    deps.publish(persisted)

    const best = pickBestVlmCandidate(scored)
    const canAutoAdvance = best !== null
      && (persisted.refineConfig.mode === 'agent' || Boolean(persisted.refineConfig.workflowId))

    if (!canAutoAdvance || !best) {
      const [fallback] = await deps.db
        .update(pipelineRuns)
        .set({
          status: 'awaiting_pick',
          error: best
            ? '未预设精修工作流，已为你标出 VLM 最高分候选图，请确认精修方式后继续'
            : 'VLM 自动初筛未产出有效评分或全部候选未通过预检，已转为人工选图',
          updatedAt: new Date(),
        })
        .where(and(eq(pipelineRuns.id, pipelineId), eq(pipelineRuns.status, 'scoring')))
        .returning()
      if (fallback) deps.publish(fallback)
      return
    }

    await deps.advanceFromAutoVlm(pipelineId, {
      promptId: best.promptId,
      artifactIndex: best.artifactIndex,
    })
  } catch (err) {
    if (ctrl.signal.aborted) return
    const [fallback] = await deps.db
      .update(pipelineRuns)
      .set({
        status: 'awaiting_pick',
        error: `VLM 自动推进失败（${err instanceof Error ? err.message : String(err)}），已转为人工选图`,
        updatedAt: new Date(),
      })
      .where(and(eq(pipelineRuns.id, pipelineId), eq(pipelineRuns.status, 'scoring')))
      .returning()
    if (fallback) deps.publish(fallback)
  } finally {
    if (deps.scoringControllers.get(pipelineId)?.controller === ctrl) {
      deps.scoringControllers.delete(pipelineId)
    }
  }
}

export async function runStartupReconcilePipelines(deps: PipelineProgressDeps): Promise<void> {
  const rows = await deps.db
    .select()
    .from(pipelineRuns)
    .where(inArray(pipelineRuns.status, ACTIVE_PIPELINE_STATUSES))
  for (const row of rows) {
    if (row.status === 'scoring' || (row.status === 'refining' && !row.refinePromptId)) {
      const msg = row.status === 'scoring'
        ? '服务重启中断了 VLM 自动评分，已转为人工选图'
        : '服务重启时精修任务尚未提交，已退回选图阶段以便重试'
      const [reverted] = await deps.db
        .update(pipelineRuns)
        .set({ status: 'awaiting_pick', error: msg, updatedAt: new Date() })
        .where(eq(pipelineRuns.id, row.id))
        .returning()
      if (reverted) deps.publish(reverted)
    } else if (row.status === 'drafting' || (row.status === 'refining' && row.refinePromptId)) {
      await runCheckPipelineProgress(deps, row.id)
    }
  }
}
