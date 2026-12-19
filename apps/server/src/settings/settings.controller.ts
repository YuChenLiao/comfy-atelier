import { Body, Controller, Get, Inject, Put } from '@nestjs/common'
import type { PublicSettings, UpdateSettingsInput } from '@atelier/shared'
import { SettingsService } from './settings.service.js'

@Controller('api/settings')
export class SettingsController {
  constructor(@Inject(SettingsService) private readonly settings: SettingsService) {}

  @Get()
  async get(): Promise<PublicSettings> {
    return this.settings.getPublic()
  }

  @Put()
  async update(@Body() body: UpdateSettingsInput): Promise<PublicSettings> {
    return this.settings.update(body ?? {})
  }
}
