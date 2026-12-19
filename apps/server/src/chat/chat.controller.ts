import { Body, Controller, Param, Post, Req, Res } from '@nestjs/common'
import type { Request, Response } from 'express'
import type { AtelierSseEvent, ChatRequestInput } from '@atelier/shared'
import { AgentLoopService } from '../agent/agent-loop.service.js'

@Controller('api/conversations')
export class ChatController {
  constructor(private readonly agent: AgentLoopService) {}

  @Post(':id/chat')
  async chat(
    @Param('id') id: string,
    @Body() body: ChatRequestInput,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
    res.setHeader('Cache-Control', 'no-cache, no-transform')
    res.setHeader('Connection', 'keep-alive')
    res.flushHeaders()

    const abortController = new AbortController()
    const onClose = (): void => {
      if (!res.writableEnded) abortController.abort()
    }
    req.on('close', onClose)

    const emit = (event: AtelierSseEvent): void => {
      if (res.writableEnded) return
      res.write(`data: ${JSON.stringify(event)}\n\n`)
    }

    try {
      await this.agent.runTurn(id, body, emit, abortController.signal)
    } finally {
      req.off('close', onClose)
      if (!res.writableEnded) res.end()
    }
  }
}
