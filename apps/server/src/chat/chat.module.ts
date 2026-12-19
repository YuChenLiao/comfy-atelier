import { Module } from '@nestjs/common'
import { AgentModule } from '../agent/agent.module.js'
import { ChatController } from './chat.controller.js'
import { ConversationsController } from './conversations.controller.js'

@Module({
  imports: [AgentModule],
  controllers: [ConversationsController, ChatController],
})
export class ChatModule {}
