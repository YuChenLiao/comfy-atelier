import { Module } from '@nestjs/common'
import { AgentLoopService } from './agent-loop.service.js'
import { ConversationTurnLock } from './conversation-turn-lock.service.js'
import { FollowupQueueService } from './followup-queue.service.js'

@Module({
  providers: [ConversationTurnLock, FollowupQueueService, AgentLoopService],
  exports: [ConversationTurnLock, FollowupQueueService, AgentLoopService],
})
export class AgentModule {}
