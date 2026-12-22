import { Body, Controller, Delete, Get, Inject, NotFoundException, Param, Post, Res } from '@nestjs/common'
import type { Response } from 'express'
import { eq } from 'drizzle-orm'
import type { AtelierSseEvent, CompactConversationResult } from '@atelier/shared'
import { AgentLoopService } from '../agent/agent-loop.service.js'
import { ConversationTurnLock } from '../agent/conversation-turn-lock.service.js'
import { InteractionGateService } from '../agent/interaction-gate.service.js'
import { parseRegenerateRequest } from '../agent/turn-regenerate.js'
import { DRIZZLE } from '../database/database.module.js'
import type { AtelierDb } from '../database/database.module.js'
import { conversations } from '../database/schema.js'
import { ConversationEventBus } from '../events/conversation-event-bus.service.js'
import { assertUuid, UUID_RE } from '../http-security.js'
import { parseChatRequest } from './chat-request.js'

@Controller('api/conversations')
export class ChatController {
  constructor(
    @Inject(DRIZZLE) private readonly db: AtelierDb,
    @Inject(AgentLoopService) private readonly agent: AgentLoopService,
    @Inject(ConversationTurnLock) private readonly turnLock: ConversationTurnLock,
    @Inject(ConversationEventBus) private readonly eventBus: ConversationEventBus,
    @Inject(InteractionGateService) private readonly interactions: InteractionGateService,
  ) {}

  private async runSseTurn(
    res: Response,
    runner: (emit: (event: AtelierSseEvent) => void, signal: AbortSignal, ac: AbortController) => Promise<void>,
  ): Promise<void> {
    res.status(200)
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
    res.setHeader('Cache-Control', 'no-cache, no-transform')
    res.setHeader('Connection', 'keep-alive')
    res.setHeader('X-Accel-Buffering', 'no')
    res.flushHeaders()

    const abortController = new AbortController()
    // Node 18+ 中 req.on('close') 会在 POST body 读完时立刻触发导致误取消；
    // 必须监听 res.on('close') 并检查 !res.writableEnded 才能准确捕获客户端断线。
    const onClose = (): void => {
      if (!res.writableEnded) abortController.abort()
    }
    res.on('close', onClose)

    const emit = (event: AtelierSseEvent): void => {
      if (res.writableEnded) return
      res.write(`data: ${JSON.stringify(event)}\n\n`)
    }

    try {
      await runner(emit, abortController.signal, abortController)
    } finally {
      res.off('close', onClose)
      if (!res.writableEnded) res.end()
    }
  }

  @Post(':id/chat')
  async chat(
    @Param('id') id: string,
    @Body() body: unknown,
    @Res() res: Response,
  ): Promise<void> {
    const input = parseChatRequest(body)
    await this.runSseTurn(res, (emit, signal, ac) =>
      this.agent.runTurn(id, input, emit, signal, ac))
  }

  @Post(':id/regenerate')
  async regenerate(
    @Param('id') id: string,
    @Body() body: unknown,
    @Res() res: Response,
  ): Promise<void> {
    const cleanId = assertUuid(id)
    const input = parseRegenerateRequest(body)
    await this.runSseTurn(res, (emit, signal, ac) =>
      this.agent.runRegenerateTurn(cleanId, input, emit, signal, ac))
  }

  @Post(':id/compact')
  compact(@Param('id') id: string): Promise<CompactConversationResult> {
    return this.agent.compactConversation(assertUuid(id))
  }

  @Post(':id/interactions/:interactionId/respond')
  respondInteraction(
    @Param('id') id: string,
    @Param('interactionId') interactionId: string,
    @Body() body: unknown,
  ) {
    return this.interactions.respond(assertUuid(id), assertUuid(interactionId, 'interactionId'), body)
  }

  @Get(':id/permissions/session')
  async getSessionPermissions(@Param('id') id: string): Promise<{ scopes: string[] }> {
    const convId = assertUuid(id)
    const [conv] = await this.db
      .select({ id: conversations.id })
      .from(conversations)
      .where(eq(conversations.id, convId))
    if (!conv) {
      throw new NotFoundException(`找不到会话：${convId}`)
    }
    return { scopes: this.interactions.getSessionAllowedScopes(convId) }
  }

  @Delete(':id/permissions/session')
  async clearSessionPermissions(@Param('id') id: string): Promise<{ ok: true; cleared: number }> {
    const convId = assertUuid(id)
    const [conv] = await this.db
      .select({ id: conversations.id })
      .from(conversations)
      .where(eq(conversations.id, convId))
    if (!conv) {
      throw new NotFoundException(`找不到会话：${convId}`)
    }
    return { ok: true, cleared: this.interactions.clearSessionScopes(convId) }
  }

  @Get(':id/events')
  async events(@Param('id') id: string, @Res() res: Response): Promise<void> {
    if (!UUID_RE.test(id)) {
      throw new NotFoundException(`找不到会话：${id}`)
    }
    const [conv] = await this.db
      .select({ id: conversations.id })
      .from(conversations)
      .where(eq(conversations.id, id))
    if (!conv) {
      throw new NotFoundException(`找不到会话：${id}`)
    }

    res.status(200)
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
    res.setHeader('Cache-Control', 'no-cache, no-transform')
    res.setHeader('Connection', 'keep-alive')
    res.setHeader('X-Accel-Buffering', 'no')
    res.flushHeaders()

    const handshake: AtelierSseEvent = {
      type: 'connected',
      conversationId: id,
      activeTurn: this.turnLock.getActiveTurn(id),
      pendingInteraction: this.interactions.getPendingForConversation(id),
    }
    res.write(`data: ${JSON.stringify(handshake)}\n\n`)
    this.eventBus.subscribeSse(id, res)
  }

  @Post(':id/abort')
  abort(@Param('id') id: string): { ok: true; aborted: boolean } {
    const aborted = this.turnLock.abort(id)
    return { ok: true, aborted }
  }
}
