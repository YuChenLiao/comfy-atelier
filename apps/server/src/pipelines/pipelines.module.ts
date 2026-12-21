import { Global, Module } from '@nestjs/common'
import { WorkflowsModule } from '../workflows/workflows.module.js'
import { PipelinesController } from './pipelines.controller.js'
import { PipelinesService } from './pipelines.service.js'

@Global()
@Module({
  imports: [WorkflowsModule],
  controllers: [PipelinesController],
  providers: [PipelinesService],
  exports: [PipelinesService],
})
export class PipelinesModule {}
