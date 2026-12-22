import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common'
import { FileInterceptor } from '@nestjs/platform-express'
import type { Response } from 'express'
import { memoryStorage } from 'multer'
import type { DirectRunResult, GenerationLineageResponse, GenerationRunDto, RunStatusDto, WorkbenchStatusDto } from '@atelier/shared'
import { detectMediaType, MIME_BY_EXT } from './image-upload.js'
import { RunSyncService } from './run-sync.service.js'
import { WorkbenchService } from './workbench.service.js'

@Controller('api')
export class MediaController {
  constructor(
    @Inject(WorkbenchService) private readonly workbench: WorkbenchService,
    @Inject(RunSyncService) private readonly runSync: RunSyncService,
  ) {}

  @Get('workbench/status')
  async status(): Promise<WorkbenchStatusDto> {
    return this.workbench.getStatus()
  }

  @Post('runs/direct')
  async directRun(@Body() body: unknown): Promise<DirectRunResult> {
    return this.runSync.submitDirectRun(body)
  }

  @Get('runs/:promptId/status')
  async runStatus(@Param('promptId') promptId: string): Promise<RunStatusDto> {
    const status = await this.workbench.getRunStatus(promptId)
    if (!status) throw new NotFoundException(`找不到运行记录：${promptId}`)
    return status
  }

  @Post('runs/:promptId/recheck')
  async recheckRun(@Param('promptId') promptId: string): Promise<RunStatusDto> {
    const status = await this.runSync.recheckRun(promptId)
    if (!status) throw new NotFoundException(`找不到运行记录：${promptId}`)
    return status
  }

  @Post('runs/:promptId/cancel')
  async cancelRun(@Param('promptId') promptId: string): Promise<RunStatusDto> {
    const status = await this.runSync.cancelRun(promptId)
    if (!status) throw new NotFoundException(`找不到运行记录：${promptId}`)
    return status
  }

  @Post('runs/:promptId/rerun')
  async rerunRun(
    @Param('promptId') promptId: string,
    @Body() body?: { artifactPath?: string },
  ): Promise<GenerationRunDto> {
    const run = await this.runSync.rerunFromRun(promptId, {
      ...(typeof body?.artifactPath === 'string' ? { artifactPath: body.artifactPath } : {}),
    })
    if (!run) throw new NotFoundException(`找不到运行记录：${promptId}`)
    return run
  }

  @Get('runs/:promptId/lineage')
  async runLineage(@Param('promptId') promptId: string): Promise<GenerationLineageResponse> {
    const lineage = await this.runSync.getLineage(promptId)
    if (!lineage.current) throw new NotFoundException(`找不到运行记录：${promptId}`)
    return lineage
  }

  @Get('runs/:promptId/preview')
  runPreview(@Param('promptId') promptId: string, @Res() res: Response): void {
    const preview = this.workbench.getRunPreview(promptId)
    if (!preview) {
      res.status(204).end()
      return
    }
    res.setHeader('Content-Type', preview.mime)
    res.setHeader('Cache-Control', 'no-store')
    if (preview.seq !== undefined) res.setHeader('X-Preview-Seq', String(preview.seq))
    res.send(Buffer.from(preview.bytes))
  }

  @Get('media/file')
  mediaFile(@Query('path') rawPath: string, @Res() res: Response): void {
    if (!rawPath || rawPath.trim() === '') {
      throw new BadRequestException('缺少 path 参数')
    }
    const resolved = path.resolve(rawPath)
    if (!this.workbench.isAuthorizedPath(resolved)) {
      throw new ForbiddenException('禁止访问未授权路径')
    }
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      throw new NotFoundException('文件不存在')
    }
    const ext = path.extname(resolved).toLowerCase()
    res.setHeader('Content-Type', MIME_BY_EXT[ext] ?? 'application/octet-stream')
    res.setHeader('Cache-Control', 'private, max-age=3600')
    res.setHeader('Vary', 'Origin')
    fs.createReadStream(resolved).pipe(res)
  }

  @Post('media/upload')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 100 * 1024 * 1024 },
    }),
  )
  uploadMedia(@UploadedFile() file?: Express.Multer.File): {
    id: string
    path: string
    name: string
    mime: string
    size: number
  } {
    if (!file) throw new BadRequestException('请上传文件字段 file')
    const detected = detectMediaType(file.buffer)
    if (!detected) {
      throw new BadRequestException('仅支持有效的图片、视频（MP4/WebM）或音频（WAV/MP3/FLAC/OGG）文件')
    }
    const filename = `atelier-${Date.now()}-${crypto.randomBytes(4).toString('hex')}${detected.ext}`
    const dir = this.workbench.uploadsDir
    fs.mkdirSync(dir, { recursive: true })
    const dest = path.join(dir, filename)
    fs.writeFileSync(dest, file.buffer)
    const originalName = path.basename(file.originalname || filename).slice(0, 200)
    const upload = this.workbench.registerUpload({
      path: dest,
      name: originalName || filename,
      mime: detected.mime,
      size: file.size,
    })
    return upload
  }
}
