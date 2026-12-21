import { Global, Module } from '@nestjs/common'
import { WorkflowsModule } from '../workflows/workflows.module.js'
import { MemoryController } from './memory.controller.js'
import { MemoryService } from './memory.service.js'

@Global()
@Module({
  imports: [WorkflowsModule],
  controllers: [MemoryController],
  providers: [MemoryService],
  exports: [MemoryService],
})
export class MemoryModule {}
