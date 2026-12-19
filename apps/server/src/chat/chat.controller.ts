import { Body, Controller, Inject, Param, Post, Res } from '@nestjs/common'
import type { Response } from 'express'
import type { AtelierSseEvent } from '@atelier/shared'
import { AgentLoopService } from '../agent/agent-loop.service.js'
import { parseChatRequest } from './chat-request.js'

@Controller('api/conversations')
export class ChatController {
  constructor(@Inject(AgentLoopService) private readonly agent: AgentLoopService) {}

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
      await this.agent.runTurn(id, input, emit, abortController.signal)
    } finally {
      res.off('close', onClose)
      if (!res.writableEnded) res.end()
    }
  }
}
