import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common'
import { asc, eq } from 'drizzle-orm'
import type { ContextCompactionSummary, ConversationDto, ForkConversationInput } from '@atelier/shared'
import type { ConversationTurnLock } from '../agent/conversation-turn-lock.service.js'
import type { AtelierDb } from '../database/database.module.js'
import { conversations, messages } from '../database/schema.js'
import { assertUuid } from '../http-security.js'

export interface ForkConversationDeps {
  db: AtelierDb
  turnLock: ConversationTurnLock
  toDto: (row: typeof conversations.$inferSelect) => Promise<ConversationDto>
}

export async function executeForkConversation(
  deps: ForkConversationDeps,
  sourceConversationId: string,
  rawBody: unknown,
): Promise<ConversationDto> {
  const cleanSourceId = assertUuid(sourceConversationId)
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    throw new BadRequestException('请求体必须是 JSON 对象')
  }
  const body = rawBody as ForkConversationInput
  if (typeof body.upToMessageId !== 'string' || body.upToMessageId.trim() === '') {
    throw new BadRequestException('缺少字段 upToMessageId')
  }
  const upToMessageId = assertUuid(body.upToMessageId.trim(), 'upToMessageId')
  if (body.title !== undefined && typeof body.title !== 'string') {
    throw new BadRequestException('字段 title 必须是字符串')
  }
  const customTitle = typeof body.title === 'string' ? body.title.trim().slice(0, 60) : ''

  const releaseLock = deps.turnLock.tryAcquire(cleanSourceId)
  if (!releaseLock) {
    throw new ConflictException('当前会话正在进行对话，请等待完成后再创建分支')
  }

  try {
    const [source] = await deps.db
      .select()
      .from(conversations)
      .where(eq(conversations.id, cleanSourceId))
    if (!source) throw new NotFoundException(`找不到会话：${cleanSourceId}`)

    const allMsgs = await deps.db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, cleanSourceId))
      .orderBy(asc(messages.seq))

    const targetIdx = allMsgs.findIndex(m => m.id === upToMessageId)
    if (targetIdx < 0) {
      throw new NotFoundException(`在当前会话中找不到消息：${upToMessageId}`)
    }

    // If forking on an assistant message containing tool_call parts, include the immediately following
    // tool result message(s) so the forked history never violates tool_call/tool_result pairing.
    let endIdx = targetIdx
    const targetMsg = allMsgs[targetIdx]!
    if (targetMsg.role === 'assistant' && targetMsg.parts.some(p => p.type === 'tool_call')) {
      while (endIdx + 1 < allMsgs.length && allMsgs[endIdx + 1]!.role === 'tool') {
        endIdx += 1
      }
    }

    const slice = allMsgs.slice(0, endIdx + 1)
    const targetSeq = Number(slice[slice.length - 1]!.seq)
    const forkTitle = customTitle || `${source.title.replace(/\s*·\s*分支$/, '')} · 分支`.slice(0, 60)

    const finalRow = await deps.db.transaction(async tx => {
      const [created] = await tx
        .insert(conversations)
        .values({
          title: forkTitle,
          provider: source.provider,
          model: source.model,
          thinkingLevel: source.thinkingLevel,
          modeId: source.modeId,
          modeSnapshot: source.modeSnapshot,
          enabledToolGroups: source.enabledToolGroups,
          compactBeforeSeq: 0,
          contextEpoch: source.contextEpoch,
          compactSummary: null,
        })
        .returning()
      const forkedId = created!.id

      const oldToNewSeq = new Map<number, number>()
      if (slice.length > 0) {
        const insertedRows = await tx
          .insert(messages)
          .values(
            slice.map(msg => ({
              conversationId: forkedId,
              role: msg.role,
              parts: msg.parts,
              tokenUsage: msg.tokenUsage,
              createdAt: msg.createdAt,
            })),
          )
          .returning({ seq: messages.seq })
        for (let i = 0; i < slice.length; i += 1) {
          const ins = insertedRows[i]
          if (ins) oldToNewSeq.set(Number(slice[i]!.seq), Number(ins.seq))
        }
      }

      const remapSeq = (oldSeq: number): number => {
        if (oldSeq <= 0 || oldSeq > targetSeq) return 0
        const exact = oldToNewSeq.get(oldSeq)
        if (exact !== undefined) return exact
        let best = 0
        for (const [o, n] of oldToNewSeq) {
          if (o <= oldSeq && n > best) best = n
        }
        return best
      }

      let nextCompactSummary: ContextCompactionSummary | null = null
      if (source.compactSummary && source.compactSummary.upToSeq > 0 && source.compactSummary.upToSeq <= targetSeq) {
        const remappedUpTo = remapSeq(source.compactSummary.upToSeq)
        if (remappedUpTo > 0) {
          nextCompactSummary = {
            ...source.compactSummary,
            upToSeq: remappedUpTo,
          }
        }
      }
      const nextCompactBeforeSeq = Math.max(
        remapSeq(Number(source.compactBeforeSeq ?? 0)),
        nextCompactSummary?.upToSeq ?? 0,
      )

      if (nextCompactBeforeSeq > 0 || nextCompactSummary !== null) {
        const [patched] = await tx
          .update(conversations)
          .set({
            compactBeforeSeq: nextCompactBeforeSeq,
            compactSummary: nextCompactSummary,
          })
          .where(eq(conversations.id, forkedId))
          .returning()
        if (patched) return patched
      }
      return created!
    })

    return deps.toDto(finalRow)
  } finally {
    releaseLock()
  }
}
