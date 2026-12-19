import { Body, Controller, Get, Inject, Post, Query } from '@nestjs/common'
import type { DiscoverModelsInput, DiscoverModelsResult, LlmProviderId, ModelInfo } from '@atelier/shared'
import { LlmRouterService } from './llm-router.service.js'

@Controller('api/models')
export class ModelsController {
  constructor(@Inject(LlmRouterService) private readonly llm: LlmRouterService) {}

  @Get()
  async list(@Query('provider') provider?: string): Promise<{ models: ModelInfo[] }> {
    const normalized: LlmProviderId | undefined = provider === 'deepseek' || provider === 'gemini' ? provider : undefined
    return { models: await this.llm.listModels(normalized) }
  }

  @Post('discover')
  async discover(@Body() body: DiscoverModelsInput): Promise<DiscoverModelsResult> {
    return this.llm.discoverModels(body ?? { provider: 'deepseek' })
  }
}
