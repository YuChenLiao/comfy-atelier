import { Controller, Get, Inject, Post, Query } from '@nestjs/common'
import type { DoctorReportDto, ServiceStatsDto } from '@atelier/shared'
import { RunSyncService } from './run-sync.service.js'
import {
  discoverLocalService,
  freeServiceMemory,
  getServiceStats,
  runServiceDoctor,
  startLocalService,
  stopLocalService,
} from './service-control.js'
import { WorkbenchService } from './workbench.service.js'

@Controller('api/workbench')
export class WorkbenchController {
  constructor(
    @Inject(WorkbenchService) private readonly workbench: WorkbenchService,
    @Inject(RunSyncService) private readonly runSync: RunSyncService,
  ) {}

  @Get('service-stats')
  async serviceStats(): Promise<ServiceStatsDto> {
    return getServiceStats(this.workbench)
  }

  @Post('service/start')
  startService() {
    return startLocalService(this.workbench)
  }

  @Post('service/stop')
  stopService() {
    return stopLocalService(this.workbench)
  }

  @Post('service/free')
  async freeMemory(): Promise<{ ok: boolean; message?: string }> {
    return freeServiceMemory(this.workbench)
  }

  @Post('service/interrupt')
  async interruptRuns(): Promise<{ ok: boolean; cancelledCount: number; message?: string }> {
    return this.runSync.interruptRunningRuns()
  }

  @Post('service/discover')
  async discover(): Promise<Record<string, unknown>> {
    return discoverLocalService(this.workbench)
  }

  @Get('doctor')
  async doctor(@Query('refresh') refresh?: string): Promise<DoctorReportDto> {
    return runServiceDoctor(this.workbench, refresh !== '0')
  }
}
