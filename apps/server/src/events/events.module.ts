import { Global, Module } from '@nestjs/common'
import { ConversationEventBus } from './conversation-event-bus.service.js'

@Global()
@Module({
  providers: [ConversationEventBus],
  exports: [ConversationEventBus],
})
export class EventsModule {}
