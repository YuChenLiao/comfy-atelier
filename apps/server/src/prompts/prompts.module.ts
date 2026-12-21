import { Global, Module } from '@nestjs/common'
import { PromptsController } from './prompts.controller.js'
import { PromptsService } from './prompts.service.js'

@Global()
@Module({
  controllers: [PromptsController],
  providers: [PromptsService],
  exports: [PromptsService],
})
export class PromptsModule {}
