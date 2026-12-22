import { BadRequestException, Controller, Get, Inject, Query } from '@nestjs/common'
import type { UsageDashboardResponse } from '@atelier/shared'
import { AnalyticsService } from './analytics.service.js'

@Controller('api/analytics')
export class AnalyticsController {
  constructor(@Inject(AnalyticsService) private readonly analytics: AnalyticsService) {}

  @Get('usage')
  getUsage(@Query('days') rawDays?: string): Promise<UsageDashboardResponse> {
    if (rawDays === undefined || rawDays.trim() === '') {
      return this.analytics.getUsageDashboard(14)
    }
    const clean = rawDays.trim()
    if (!/^\d+$/.test(clean)) {
      throw new BadRequestException('参数 days 必须是正整数（1–90）')
    }
    const parsed = Number.parseInt(clean, 10)
    if (parsed < 1) {
      throw new BadRequestException('参数 days 必须是正整数（1–90）')
    }
    return this.analytics.getUsageDashboard(parsed)
  }
}
