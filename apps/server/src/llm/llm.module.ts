import { Global, Module } from '@nestjs/common'
import { LlmRouterService } from './llm-router.service.js'
import { ModelsController } from './models.controller.js'

@Global()
@Module({
  controllers: [ModelsController],
  providers: [LlmRouterService],
  exports: [LlmRouterService],
})
export class LlmModule {}
