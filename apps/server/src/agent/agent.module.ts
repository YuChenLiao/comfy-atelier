import { Module } from '@nestjs/common'
import { AgentLoopService } from './agent-loop.service.js'
import { ConversationTurnLock } from './conversation-turn-lock.service.js'

@Module({
  providers: [ConversationTurnLock, AgentLoopService],
  exports: [ConversationTurnLock, AgentLoopService],
})
export class AgentModule {}
