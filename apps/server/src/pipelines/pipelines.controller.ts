import { Body, Controller, Get, Inject, Param, Post } from '@nestjs/common'
import type { AdvancePipelineInput, PipelineRunDto, StartPipelineInput } from '@atelier/shared'
import { PipelinesService } from './pipelines.service.js'

@Controller('api')
export class PipelinesController {
  constructor(@Inject(PipelinesService) private readonly pipelines: PipelinesService) {}

  @Get('conversations/:id/pipelines')
  async listByConversation(@Param('id') id: string): Promise<{ pipelines: PipelineRunDto[] }> {
    const pipelines = await this.pipelines.listByConversation(id)
    return { pipelines }
  }

  @Post('pipelines')
  start(@Body() body: StartPipelineInput): Promise<PipelineRunDto> {
    return this.pipelines.startPipeline(body, { source: 'http' })
  }

  @Get('pipelines/:id')
  getOne(@Param('id') id: string): Promise<PipelineRunDto> {
    return this.pipelines.getById(id)
  }

  @Post('pipelines/:id/advance')
  advance(
    @Param('id') id: string,
    @Body() body: AdvancePipelineInput,
  ): Promise<PipelineRunDto> {
    return this.pipelines.advancePipeline(id, body)
  }

  @Post('pipelines/:id/cancel')
  cancel(@Param('id') id: string): Promise<PipelineRunDto> {
    return this.pipelines.cancelPipeline(id)
  }
}
