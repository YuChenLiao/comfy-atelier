import { Module } from '@nestjs/common'
import { AgentLoopService } from './agent-loop.service.js'
import { ConversationTurnLock } from './conversation-turn-lock.service.js'
import { FollowupQueueService } from './followup-queue.service.js'
import { InteractionGateService } from './interaction-gate.service.js'

@Module({
  providers: [ConversationTurnLock, FollowupQueueService, InteractionGateService, AgentLoopService],
  exports: [ConversationTurnLock, FollowupQueueService, InteractionGateService, AgentLoopService],
})
export class AgentModule {}
