import { Body, Controller, Delete, Get, Inject, Param, Post, Put } from '@nestjs/common'
import type {
  CloudProfileDto,
  CloudProfilesStateDto,
  CloudProfileUpsertInput,
  CloudTestInput,
  CloudTestResultDto,
  RunConfigDto,
  RunConfigUpdateInput,
} from '@atelier/shared'
import { CloudConfigService } from './cloud-config.service.js'

@Controller('api/workbench')
export class CloudConfigController {
  constructor(
    @Inject(CloudConfigService) private readonly cloudConfig: CloudConfigService,
  ) {}

  @Get('cloud/profiles')
  getProfiles(): CloudProfilesStateDto {
    return this.cloudConfig.getProfilesState()
  }

  @Post('cloud/profiles')
  upsertProfile(
    @Body() body: CloudProfileUpsertInput,
  ): Promise<CloudProfilesStateDto & { profile: CloudProfileDto }> {
    return this.cloudConfig.upsertProfile(body)
  }

  @Post('cloud/activate')
  activateProfile(
    @Body() body: { profileId?: string | null },
  ): Promise<CloudProfilesStateDto> {
    return this.cloudConfig.activateProfile(body?.profileId ?? null)
  }

  @Delete('cloud/profiles/:id')
  deleteProfile(
    @Param('id') id: string,
  ): Promise<CloudProfilesStateDto & { deleted: boolean; resetToLocal: boolean }> {
    return this.cloudConfig.deleteProfile(id)
  }

  @Post('cloud/test')
  testConnection(@Body() body: CloudTestInput): Promise<CloudTestResultDto> {
    return this.cloudConfig.testConnection(body ?? {})
  }

  @Get('run-config')
  getRunConfig(): Promise<RunConfigDto> {
    return this.cloudConfig.getRunConfig()
  }

  @Put('run-config')
  updateRunConfig(@Body() body: RunConfigUpdateInput): Promise<RunConfigDto> {
    return this.cloudConfig.updateRunConfig(body ?? {})
  }
}
