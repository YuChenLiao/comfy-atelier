import { Controller, Get, Inject, Param, Post, Query } from '@nestjs/common'
import type { BackgroundJobDto, BackgroundJobsListResponse } from '@atelier/shared'
import { BackgroundJobsService } from './background-jobs.service.js'

@Controller('api/jobs')
export class JobsController {
  constructor(@Inject(BackgroundJobsService) private readonly jobs: BackgroundJobsService) {}

  @Get()
  list(@Query('limit') rawLimit?: string): Promise<BackgroundJobsListResponse> {
    const parsed = rawLimit ? Number.parseInt(rawLimit, 10) : 30
    const limit = Number.isFinite(parsed) && parsed > 0 ? Math.min(100, parsed) : 30
    return this.jobs.listSummary(limit)
  }

  @Post(':id/retry')
  retry(@Param('id') id: string): Promise<BackgroundJobDto> {
    return this.jobs.retryJob(id)
  }

  @Post(':id/cancel')
  cancel(@Param('id') id: string): Promise<BackgroundJobDto> {
    return this.jobs.cancelJob(id)
  }
}
