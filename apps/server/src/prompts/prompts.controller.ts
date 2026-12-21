import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common'
import type {
  CreateSkillInput,
  DuplicateSkillInput,
  PromptConfigDto,
  PromptConfigUpdateInput,
  PromptSkillDto,
  SkillKind,
  UpdateSkillInput,
} from '@atelier/shared'
import { PromptsService } from './prompts.service.js'

@Controller('api')
export class PromptsController {
  constructor(@Inject(PromptsService) private readonly prompts: PromptsService) {}

  @Get('prompts/config')
  getConfig(): Promise<PromptConfigDto> {
    return this.prompts.getConfig()
  }

  @Put('prompts/config')
  updateConfig(@Body() body: PromptConfigUpdateInput): Promise<PromptConfigDto> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('请求体必须是 JSON 对象')
    }
    return this.prompts.updateConfig(body)
  }

  @Get('skills')
  async listSkills(@Query('kind') kind?: string): Promise<{ skills: PromptSkillDto[] }> {
    let filter: SkillKind | undefined
    if (kind !== undefined && kind !== '') {
      if (kind !== 'general' && kind !== 'mode') {
        throw new BadRequestException('kind 参数仅支持 general 或 mode')
      }
      filter = kind
    }
    return { skills: await this.prompts.listSkills(filter) }
  }

  @Post('skills')
  createSkill(@Body() body: CreateSkillInput): Promise<PromptSkillDto> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('请求体必须是 JSON 对象')
    }
    return this.prompts.createSkill(body)
  }

  @Patch('skills/:id')
  updateSkill(
    @Param('id') id: string,
    @Body() body: UpdateSkillInput,
  ): Promise<PromptSkillDto> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('请求体必须是 JSON 对象')
    }
    return this.prompts.updateSkill(id, body)
  }

  @Post('skills/:id/duplicate')
  duplicateSkill(
    @Param('id') id: string,
    @Body() body: DuplicateSkillInput,
  ): Promise<PromptSkillDto> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('请求体必须是 JSON 对象')
    }
    return this.prompts.duplicateSkill(id, body)
  }

  @Delete('skills/:id')
  deleteSkill(@Param('id') id: string): Promise<{ ok: true; resetDefaultMode: boolean }> {
    return this.prompts.deleteSkill(id)
  }
}
