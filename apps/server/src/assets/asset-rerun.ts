import { BadRequestException, ForbiddenException } from '@nestjs/common'
import { eq } from 'drizzle-orm'
import type { AssetItemDto, GenerationRunDto, RunState } from '@atelier/shared'
import type { AtelierDb } from '../database/database.module.js'
import { conversations, generationRuns } from '../database/schema.js'
import type { ConversationEventBus } from '../events/conversation-event-bus.service.js'
import { normalizeArtifacts } from '../workbench/run-actions.js'
import type { RunSyncService } from '../workbench/run-sync.service.js'
import type { WorkbenchService } from '../workbench/workbench.service.js'

export interface AssetRerunDeps {
  db: AtelierDb
  workbench: WorkbenchService
  runSync: RunSyncService
  eventBus?: ConversationEventBus
  assertUuid: (value: string, label?: string) => string
}

export async function executeRerunFromAsset(
  deps: AssetRerunDeps,
  item: AssetItemDto,
  opts?: { conversationId?: string },
): Promise<{ run: GenerationRunDto; conversationId: string; createdConversation: boolean }> {
  if (item.trashedAt !== null) {
    throw new BadRequestException('回收站中的资产不可重跑，请先还原')
  }
  if (!deps.workbench.isAuthorizedPath(item.filePath)) {
    throw new ForbiddenException('该资产路径未通过授权校验')
  }

  let targetConversationId: string | undefined
  let createdConversation = false
  const candidates = [
    opts?.conversationId ? deps.assertUuid(opts.conversationId, 'conversationId') : undefined,
    item.conversationId ?? undefined,
  ]
  for (const cid of candidates) {
    if (!cid) continue
    const [found] = await deps.db
      .select({ id: conversations.id })
      .from(conversations)
      .where(eq(conversations.id, cid))
    if (found) {
      targetConversationId = found.id
      break
    }
  }
  if (!targetConversationId) {
    const [created] = await deps.db
      .insert(conversations)
      .values({ title: '资产重跑' })
      .returning()
    targetConversationId = created!.id
    createdConversation = true
  }

  const allTools = deps.workbench.getTools('full')
  const rerunTool = allTools.find(t => t.name === 'comfyui_rerun')
  const runTool = allTools.find(t => t.name === 'comfyui_run')
  const callId = `asset-rerun-${item.id.slice(0, 8)}-${Date.now()}`
  deps.runSync.registerCallConversation(callId, targetConversationId)

  let toolResult: unknown
  try {
    if (rerunTool) {
      toolResult = await rerunTool.execute(
        { from: item.filePath, seed: 'random', wait: false },
        { callId, sessionId: targetConversationId, outputDir: deps.workbench.outputDir },
      )
    }
    const isRerunOk = Boolean(
      toolResult
      && typeof toolResult === 'object'
      && (toolResult as { ok?: unknown }).ok !== false
      && typeof (toolResult as { promptId?: unknown }).promptId === 'string',
    )
    if (!isRerunOk && runTool && item.workflowId) {
      const nextVars: Record<string, unknown> = { ...(item.vars ?? {}) }
      const randomSeed = Math.floor(Math.random() * 2_147_483_647)
      if ('seed' in nextVars) nextVars.seed = randomSeed
      if ('noise_seed' in nextVars) nextVars.noise_seed = randomSeed
      toolResult = await runTool.execute(
        { workflow: { id: item.workflowId }, vars: nextVars, wait: false },
        { callId, sessionId: targetConversationId, outputDir: deps.workbench.outputDir },
      )
    }
  } finally {
    deps.runSync.unregisterCallConversation(callId)
  }

  const bag = toolResult && typeof toolResult === 'object' ? (toolResult as Record<string, unknown>) : {}
  const newPromptId = typeof bag.promptId === 'string' ? bag.promptId.trim() : ''
  if (!newPromptId || bag.ok === false) {
    const reason = typeof bag.error === 'string'
      ? bag.error
      : typeof bag.message === 'string'
        ? bag.message
        : '资产换种重跑失败'
    throw new BadRequestException(reason)
  }

  const nextWorkflowId = typeof bag.workflowId === 'string' && bag.workflowId !== '' ? bag.workflowId : item.workflowId
  const nextVars = (bag.effective && typeof bag.effective === 'object' && !Array.isArray(bag.effective))
    ? (bag.effective as Record<string, unknown>)
    : (bag.effectiveVars && typeof bag.effectiveVars === 'object' && !Array.isArray(bag.effectiveVars))
      ? (bag.effectiveVars as Record<string, unknown>)
      : item.vars
  const nextArtifacts = normalizeArtifacts(bag.artifacts)
  const memState = deps.workbench.runtime.driver.runs.get(newPromptId)?.state as RunState | undefined
  const initialState: RunState = memState ?? (nextArtifacts.length > 0 ? 'done' : 'queued')

  const inserted = await deps.db
    .insert(generationRuns)
    .values({
      promptId: newPromptId,
      conversationId: targetConversationId,
      messageId: null,
      toolCallId: `rerun:${item.promptId ?? item.id}`,
      workflowId: nextWorkflowId,
      workflowHash: null,
      state: initialState,
      vars: nextVars,
      artifacts: nextArtifacts,
      finishedAt: initialState === 'done' ? new Date() : null,
    })
    .onConflictDoNothing({ target: generationRuns.promptId })
    .returning()

  let runRow = inserted[0]
  if (!runRow) {
    const existing = await deps.db.select().from(generationRuns).where(eq(generationRuns.promptId, newPromptId))
    runRow = existing[0]
  }
  if (!runRow) throw new BadRequestException('重跑记录写入失败')

  const runDto: GenerationRunDto = {
    promptId: runRow.promptId,
    conversationId: runRow.conversationId,
    messageId: runRow.messageId,
    toolCallId: runRow.toolCallId,
    workflowId: runRow.workflowId,
    workflowHash: runRow.workflowHash,
    state: runRow.state,
    vars: runRow.vars,
    artifacts: runRow.artifacts,
    starred: runRow.starred,
    error: runRow.error ?? null,
    submittedAt: runRow.submittedAt.toISOString(),
    finishedAt: runRow.finishedAt ? runRow.finishedAt.toISOString() : null,
  }

  deps.eventBus?.publish(targetConversationId, { type: 'run_registered', run: runDto })
  await deps.runSync.onRunRegistered(newPromptId, targetConversationId)
  return { run: runDto, conversationId: targetConversationId, createdConversation }
}
