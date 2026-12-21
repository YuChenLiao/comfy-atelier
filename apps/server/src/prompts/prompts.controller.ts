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
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common'
import { FileInterceptor } from '@nestjs/platform-express'
import type { Response } from 'express'
import type {
  CreateSkillInput,
  DuplicateSkillInput,
  PromptConfigDto,
  PromptConfigUpdateInput,
  PromptSkillDto,
  SkillImportConflictMode,
  SkillImportResultDto,
  SkillKind,
  UpdateSkillInput,
} from '@atelier/shared'
import { PromptsService } from './prompts.service.js'
import { MAX_BUNDLE_UPLOAD_BYTES } from './skill-bundle.js'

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

  @Post('skills/import')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_BUNDLE_UPLOAD_BYTES } }))
  importSkill(
    @UploadedFile() file: { buffer: Buffer; originalname?: string } | undefined,
    @Body() body: { kind?: string; conflict?: string } | undefined,
  ): Promise<SkillImportResultDto> {
    if (!file || !file.buffer) {
      throw new BadRequestException('请上传 .zip 技能包或 .md 文件')
    }
    const defaultKind: SkillKind = body?.kind === 'mode' ? 'mode' : 'general'
    const rawConflict = body?.conflict
    const conflict: SkillImportConflictMode = rawConflict === 'rename' || rawConflict === 'overwrite'
      ? rawConflict
      : 'fail'
    return this.prompts.importSkillFile(file, { defaultKind, conflict })
  }

  @Get('skills/:id/export')
  async exportSkill(
    @Param('id') id: string,
    @Query('format') format: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const fmt = format === 'zip' || format === 'md' ? format : undefined
    const out = await this.prompts.exportSkill(id, fmt)
    res.setHeader('Content-Type', out.contentType)
    res.setHeader('Content-Disposition', `attachment; filename="${out.filename}"`)
    res.send(out.buffer)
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
