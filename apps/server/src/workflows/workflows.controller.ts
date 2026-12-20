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
  Query,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common'
import { FileInterceptor } from '@nestjs/platform-express'
import type { Response } from 'express'
import { memoryStorage } from 'multer'
import { WORKFLOW_BUNDLE_MAX_BYTES } from 'agent-comfyui-workbench-core/workflow'
import type {
  WorkflowAuditDto,
  WorkflowBootstrapResultDto,
  WorkflowBundlePreviewDto,
  WorkflowImportResultDto,
  WorkflowListResponse,
  WorkflowSurfaceDto,
  WorkflowUpdateInput,
  WorkflowUpdateResult,
} from '@atelier/shared'
import { WorkflowsService } from './workflows.service.js'

@Controller('api/workflows')
export class WorkflowsController {
  constructor(@Inject(WorkflowsService) private readonly workflows: WorkflowsService) {}

  @Get()
  async list(
    @Query('refresh') refresh?: string,
    @Query('inputs') inputs?: string,
  ): Promise<WorkflowListResponse> {
    return this.workflows.list({
      refresh: refresh === '1',
      ...(inputs ? { inputs } : {}),
    })
  }

  @Get('audit')
  async audit(@Query('refresh') refresh?: string): Promise<WorkflowAuditDto> {
    return this.workflows.audit(refresh === '1')
  }

  @Post('bootstrap')
  async bootstrap(@Query('kinds') kinds?: string): Promise<WorkflowBootstrapResultDto> {
    const parsed = kinds ? kinds.split(',').map(s => s.trim()).filter(Boolean) : undefined
    return this.workflows.bootstrap(parsed)
  }

  @Post('import')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 32 * 1024 * 1024, fieldSize: 16 * 1024 * 1024 },
    }),
  )
  async importWorkflow(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: Record<string, unknown> | undefined,
  ): Promise<WorkflowImportResultDto> {
    return this.workflows.importWorkflow({
      ...(file ? { file: { buffer: file.buffer, originalname: file.originalname, mimetype: file.mimetype } } : {}),
      ...(body ? { body } : {}),
    })
  }

  @Post('import-bundle')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: WORKFLOW_BUNDLE_MAX_BYTES, fieldSize: 2 * 1024 * 1024 },
    }),
  )
  async importBundle(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Query('preview') previewQuery: string | undefined,
    @Query('workflowId') workflowIdQuery: string | undefined,
    @Query('overwrite') overwriteQuery: string | undefined,
    @Body() body: Record<string, unknown> | undefined,
  ): Promise<WorkflowBundlePreviewDto | WorkflowImportResultDto> {
    if (!file || !file.buffer?.length) {
      throw new BadRequestException('请上传 .cwb.zip 工作流分享包')
    }
    const wfId = (typeof body?.workflowId === 'string' ? body.workflowId : undefined) ?? workflowIdQuery
    return this.workflows.importBundle({
      buffer: file.buffer,
      preview: body?.preview ?? previewQuery,
      ...(wfId ? { workflowId: wfId } : {}),
      overwrite: body?.overwrite ?? overwriteQuery,
      modelMap: body?.modelMap,
    })
  }

  @Get(':id/export-bundle')
  exportBundle(@Param('id') id: string, @Res() res: Response): void {
    const exported = this.workflows.exportBundle(id)
    const fallbackName = `${id.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')}.cwb.zip`
    res.setHeader('Content-Type', 'application/zip')
    res.setHeader('Content-Length', String(exported.buffer.length))
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${fallbackName}"; filename*=UTF-8''${encodeURIComponent(exported.filename)}`,
    )
    res.setHeader('X-Cwb-Redacted-Count', String(exported.redactedCount))
    res.setHeader('Cache-Control', 'no-store')
    res.send(exported.buffer)
  }

  @Get(':id')
  async detail(
    @Param('id') id: string,
    @Query('refresh') refresh?: string,
  ): Promise<WorkflowSurfaceDto> {
    return this.workflows.getDetail(id, refresh === '1')
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body() body: WorkflowUpdateInput): WorkflowUpdateResult {
    return this.workflows.update(id, body ?? {})
  }

  @Delete(':id')
  remove(@Param('id') id: string): { ok: true; workflowId: string } {
    return this.workflows.remove(id)
  }
}
