import { Module } from '@nestjs/common'
import { AgentLoopService } from './agent-loop.service.js'

@Module({
  providers: [AgentLoopService],
  exports: [AgentLoopService],
})
export class AgentModule {}
