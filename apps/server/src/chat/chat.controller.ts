import { Body, Controller, Get, Inject, NotFoundException, Param, Post, Res } from '@nestjs/common'
import type { Response } from 'express'
import { eq } from 'drizzle-orm'
import type { AtelierSseEvent } from '@atelier/shared'
import { AgentLoopService } from '../agent/agent-loop.service.js'
import { ConversationTurnLock } from '../agent/conversation-turn-lock.service.js'
import { DRIZZLE } from '../database/database.module.js'
import type { AtelierDb } from '../database/database.module.js'
import { conversations } from '../database/schema.js'
import { ConversationEventBus } from '../events/conversation-event-bus.service.js'
import { parseChatRequest } from './chat-request.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

@Controller('api/conversations')
export class ChatController {
  constructor(
    @Inject(DRIZZLE) private readonly db: AtelierDb,
    @Inject(AgentLoopService) private readonly agent: AgentLoopService,
    @Inject(ConversationTurnLock) private readonly turnLock: ConversationTurnLock,
    @Inject(ConversationEventBus) private readonly eventBus: ConversationEventBus,
  ) {}

  @Post(':id/chat')
  async chat(
    @Param('id') id: string,
    @Body() body: unknown,
    @Res() res: Response,
  ): Promise<void> {
    const input = parseChatRequest(body)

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
      await this.agent.runTurn(id, input, emit, abortController.signal, abortController)
    } finally {
      res.off('close', onClose)
      if (!res.writableEnded) res.end()
    }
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
