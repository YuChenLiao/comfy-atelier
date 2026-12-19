import { Controller, Get, Query } from '@nestjs/common'
import type { LlmProviderId, ModelInfo } from '@atelier/shared'
import { LlmRouterService } from './llm-router.service.js'

@Controller('api/models')
export class ModelsController {
  constructor(private readonly llm: LlmRouterService) {}

  @Get()
  async list(@Query('provider') provider?: string): Promise<{ models: ModelInfo[] }> {
    const normalized: LlmProviderId | undefined = provider === 'deepseek' || provider === 'gemini' ? provider : undefined
    return { models: await this.llm.listModels(normalized) }
  }
}
