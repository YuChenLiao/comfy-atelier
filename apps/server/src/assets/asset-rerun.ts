import { BadRequestException, ForbiddenException } from '@nestjs/common'
import { eq } from 'drizzle-orm'
import type { AssetItemDto, GenerationRunDto } from '@atelier/shared'
import type { AtelierDb } from '../database/database.module.js'
import { conversations } from '../database/schema.js'
import type { ConversationEventBus } from '../events/conversation-event-bus.service.js'
import { submitDeterministicRerun } from '../workbench/run-persistence.js'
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

  const runDto = await submitDeterministicRerun(
    {
      db: deps.db,
      workbench: deps.workbench,
      emit: deps.eventBus
        ? ev => deps.eventBus!.publish(targetConversationId, ev)
        : undefined,
      registerCallConversation: (callId, convId) => deps.runSync.registerCallConversation(callId, convId),
      unregisterCallConversation: callId => deps.runSync.unregisterCallConversation(callId),
      onRunRegistered: (promptId, convId) => deps.runSync.onRunRegistered(promptId, convId),
    },
    {
      conversationId: targetConversationId,
      fromPath: item.filePath,
      fallbackWorkflowId: item.workflowId,
      fallbackWorkflowHash: null,
      fallbackVars: item.vars,
      toolCallId: `rerun:${item.promptId ?? item.id}`,
      callId: `asset-rerun-${item.id.slice(0, 8)}-${Date.now()}`,
      parentPromptId: item.promptId ?? null,
      parentAssetId: item.id,
      errorFallbackMessage: '资产换种重跑失败',
    },
  )

  return { run: runDto, conversationId: targetConversationId, createdConversation }
}
