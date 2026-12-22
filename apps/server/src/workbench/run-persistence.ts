import { BadRequestException } from '@nestjs/common'
import { eq } from 'drizzle-orm'
import type { AtelierSseEvent, GenerationRunDto, RunArtifact, RunState } from '@atelier/shared'
import type { AtelierDb } from '../database/database.module.js'
import { generationRuns } from '../database/schema.js'
import { normalizeRunArtifacts } from './run-state.js'
import type { WorkbenchService } from './workbench.service.js'

export function toGenerationRunDto(row: typeof generationRuns.$inferSelect): GenerationRunDto {
  return {
    promptId: row.promptId,
    conversationId: row.conversationId,
    messageId: row.messageId,
    toolCallId: row.toolCallId,
    workflowId: row.workflowId,
    workflowHash: row.workflowHash,
    state: row.state,
    vars: row.vars,
    artifacts: row.artifacts,
    starred: row.starred,
    error: row.error ?? null,
    submittedAt: row.submittedAt.toISOString(),
    finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
    parentPromptId: row.parentPromptId ?? null,
    parentAssetId: row.parentAssetId ?? null,
  }
}

export interface UpsertRunInput {
  promptId: string
  conversationId: string
  messageId: string | null
  toolCallId: string | null
  workflowId: string
  workflowHash: string | null
  vars: Record<string, unknown>
  artifacts: RunArtifact[]
  parentPromptId?: string | null
  parentAssetId?: string | null
}

export async function upsertAndRegisterRun(
  deps: {
    db: AtelierDb
    workbench: WorkbenchService
    emit?: (event: AtelierSseEvent) => void
    onRunRegistered?: (promptId: string, conversationId: string) => Promise<void>
  },
  input: UpsertRunInput,
): Promise<GenerationRunDto | null> {
  const memState = deps.workbench.runtime?.driver?.runs?.get(input.promptId)?.state as RunState | undefined
  const initialState: RunState = memState ?? (input.artifacts.length > 0 ? 'done' : 'queued')

  const inserted = await deps.db
    .insert(generationRuns)
    .values({
      promptId: input.promptId,
      conversationId: input.conversationId,
      messageId: input.messageId,
      toolCallId: input.toolCallId,
      workflowId: input.workflowId,
      workflowHash: input.workflowHash,
      state: initialState,
      vars: input.vars,
      artifacts: input.artifacts,
      parentPromptId: input.parentPromptId ?? null,
      parentAssetId: input.parentAssetId ?? null,
      finishedAt: initialState === 'done' ? new Date() : null,
    })
    .onConflictDoNothing({ target: generationRuns.promptId })
    .returning()

  let runRow = inserted[0]
  if (!runRow) {
    const existing = await deps.db
      .select()
      .from(generationRuns)
      .where(eq(generationRuns.promptId, input.promptId))
    runRow = existing[0]
  }
  if (!runRow) return null

  const dto = toGenerationRunDto(runRow)
  deps.emit?.({ type: 'run_registered', run: dto })
  await deps.onRunRegistered?.(input.promptId, input.conversationId)
  return dto
}

export interface DeterministicRerunInput {
  conversationId: string
  fromPath?: string
  fallbackWorkflowId: string
  fallbackWorkflowHash: string | null
  fallbackVars: Record<string, unknown>
  toolCallId: string
  callId: string
  parentPromptId?: string | null
  parentAssetId?: string | null
  errorFallbackMessage: string
}

export async function submitDeterministicRerun(
  deps: {
    db: AtelierDb
    workbench: WorkbenchService
    emit?: (event: AtelierSseEvent) => void
    registerCallConversation: (callId: string, conversationId: string) => void
    unregisterCallConversation: (callId: string) => void
    onRunRegistered: (promptId: string, conversationId: string) => Promise<void>
  },
  input: DeterministicRerunInput,
): Promise<GenerationRunDto> {
  const allTools = deps.workbench.getTools()
  const rerunTool = allTools.find(t => t.name === 'comfyui_rerun')
  const runTool = allTools.find(t => t.name === 'comfyui_run')
  deps.registerCallConversation(input.callId, input.conversationId)

  let toolResult: unknown
  try {
    // 0-token deterministic rerun intentionally omits deliverNotice so it never wakes LLM.
    if (input.fromPath && rerunTool) {
      toolResult = await rerunTool.execute(
        { from: input.fromPath, seed: 'random', wait: false },
        {
          callId: input.callId,
          sessionId: input.conversationId,
          outputDir: deps.workbench.outputDir,
        },
      )
    }

    const isRerunOk = Boolean(
      toolResult
      && typeof toolResult === 'object'
      && (toolResult as { ok?: unknown }).ok !== false
      && typeof (toolResult as { promptId?: unknown }).promptId === 'string',
    )

    if (!isRerunOk && runTool && input.fallbackWorkflowId) {
      const nextVars: Record<string, unknown> = { ...(input.fallbackVars ?? {}) }
      const randomSeed = Math.floor(Math.random() * 2_147_483_647)
      if ('seed' in nextVars) nextVars.seed = randomSeed
      if ('noise_seed' in nextVars) nextVars.noise_seed = randomSeed
      if ('random_seed' in nextVars) nextVars.random_seed = randomSeed
      toolResult = await runTool.execute(
        { workflow: { id: input.fallbackWorkflowId }, vars: nextVars, wait: false },
        {
          callId: input.callId,
          sessionId: input.conversationId,
          outputDir: deps.workbench.outputDir,
        },
      )
    }
  } finally {
    deps.unregisterCallConversation(input.callId)
  }

  const bag = toolResult && typeof toolResult === 'object' ? (toolResult as Record<string, unknown>) : {}
  const newPromptId = typeof bag.promptId === 'string' ? bag.promptId.trim() : ''
  if (!newPromptId || bag.ok === false) {
    const reason = typeof bag.error === 'string'
      ? bag.error
      : typeof bag.message === 'string'
        ? bag.message
        : input.errorFallbackMessage
    throw new BadRequestException(reason)
  }

  const nextWorkflowId = typeof bag.workflowId === 'string' && bag.workflowId !== ''
    ? bag.workflowId
    : input.fallbackWorkflowId
  const nextWorkflowHash = typeof bag.workflowHash === 'string' && bag.workflowHash !== ''
    ? bag.workflowHash
    : input.fallbackWorkflowHash
  const nextVars = (bag.effective && typeof bag.effective === 'object' && !Array.isArray(bag.effective))
    ? (bag.effective as Record<string, unknown>)
    : (bag.effectiveVars && typeof bag.effectiveVars === 'object' && !Array.isArray(bag.effectiveVars))
      ? (bag.effectiveVars as Record<string, unknown>)
      : input.fallbackVars
  const nextArtifacts = normalizeRunArtifacts(bag.artifacts)

  const dto = await upsertAndRegisterRun(deps, {
    promptId: newPromptId,
    conversationId: input.conversationId,
    messageId: null,
    toolCallId: input.toolCallId,
    workflowId: nextWorkflowId,
    workflowHash: nextWorkflowHash,
    vars: nextVars,
    artifacts: nextArtifacts,
    parentPromptId: input.parentPromptId ?? null,
    parentAssetId: input.parentAssetId ?? null,
  })
  if (!dto) throw new BadRequestException('重跑记录写入失败')
  return dto
}
