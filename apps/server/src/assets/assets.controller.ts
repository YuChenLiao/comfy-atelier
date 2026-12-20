import fs from 'node:fs'
import { BadRequestException, Body, Controller, Delete, Get, Inject, Param, Post, Query, Res } from '@nestjs/common'
import type { Response } from 'express'
import type {
  AssetAspectFilter,
  AssetInspectResult,
  AssetItemDto,
  AssetKind,
  AssetListResponse,
  GenerationRunDto,
} from '@atelier/shared'
import { AssetsService } from './assets.service.js'

@Controller('api/assets')
export class AssetsController {
  constructor(@Inject(AssetsService) private readonly assets: AssetsService) {}

  @Get()
  list(
    @Query('q') q?: string,
    @Query('workflow') workflow?: string,
    @Query('checkpoint') checkpoint?: string,
    @Query('aspect') aspect?: string,
    @Query('favorite') favorite?: string,
    @Query('kind') kind?: string,
    @Query('offset') offset?: string,
    @Query('limit') limit?: string,
  ): Promise<AssetListResponse> {
    const parsedAspect: AssetAspectFilter =
      aspect === 'landscape' || aspect === 'portrait' || aspect === 'square' ? aspect : ''
    const parsedKind: AssetKind | undefined =
      kind === 'image' || kind === 'video' || kind === 'audio' ? kind : undefined
    return this.assets.list({
      ...(q ? { q } : {}),
      ...(workflow ? { workflow } : {}),
      ...(checkpoint ? { checkpoint } : {}),
      ...(parsedAspect ? { aspect: parsedAspect } : {}),
      ...(favorite === '1' || favorite === 'true' ? { favorite: true } : {}),
      ...(parsedKind ? { kind: parsedKind } : {}),
      offset: Number.parseInt(offset ?? '0', 10) || 0,
      limit: Number.parseInt(limit ?? '40', 10) || 40,
    })
  }

  // Static routes MUST be declared before dynamic :id routes so "trash" / "by-prompt" never hit UUID parsing.
  @Get('trash')
  listTrash(
    @Query('offset') offset?: string,
    @Query('limit') limit?: string,
  ): Promise<{ items: AssetItemDto[]; total: number }> {
    return this.assets.listTrash(
      Number.parseInt(offset ?? '0', 10) || 0,
      Number.parseInt(limit ?? '60', 10) || 60,
    )
  }

  @Delete('trash')
  emptyTrash(): Promise<{ deleted: number }> {
    return this.assets.emptyTrash()
  }

  @Post('trash/batch')
  trashBatch(@Body() body: { ids?: unknown }): Promise<{ trashed: number }> {
    if (!body || !Array.isArray(body.ids)) {
      throw new BadRequestException('字段 ids 必须是 UUID 数组')
    }
    const ids = body.ids.filter((x): x is string => typeof x === 'string')
    if (ids.length !== body.ids.length) {
      throw new BadRequestException('字段 ids 包含非字符串元素')
    }
    return this.assets.trashMany(ids)
  }

  @Get('by-prompt/:promptId')
  listByPromptId(@Param('promptId') promptId: string): Promise<{ items: AssetItemDto[] }> {
    return this.assets.listByPromptId(promptId).then(items => ({ items }))
  }

  @Get(':id')
  inspect(@Param('id') id: string): Promise<AssetInspectResult> {
    return this.assets.inspectAsset(id)
  }

  @Get(':id/thumb')
  async thumb(@Param('id') id: string, @Res() res: Response): Promise<void> {
    const resolved = await this.assets.resolveThumbFile(id)
    if (!fs.existsSync(resolved.filePath)) {
      res.status(404).json({ ok: false, message: '文件不存在' })
      return
    }
    res.setHeader('Content-Type', resolved.mime)
    res.setHeader('Cache-Control', 'private, max-age=86400')
    fs.createReadStream(resolved.filePath).pipe(res)
  }

  @Get(':id/workflow')
  async workflow(@Param('id') id: string, @Res() res: Response): Promise<void> {
    const { fileName, workflow } = await this.assets.getWorkflowJson(id)
    const safeName = fileName.replace(/\.[^.]+$/, '') + '.workflow.json'
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(safeName)}"`)
    res.send(JSON.stringify(workflow, null, 2))
  }

  @Post(':id/favorite')
  setFavorite(
    @Param('id') id: string,
    @Body() body?: { favorite?: boolean },
  ): Promise<AssetItemDto> {
    return this.assets.setFavorite(id, body?.favorite)
  }

  @Post(':id/trash')
  trashOne(@Param('id') id: string): Promise<{ trashed: number }> {
    return this.assets.trashMany([id])
  }

  @Post(':id/restore')
  restore(@Param('id') id: string): Promise<AssetItemDto> {
    return this.assets.restore(id)
  }

  @Delete(':id')
  deletePermanent(@Param('id') id: string): Promise<{ ok: true }> {
    return this.assets.deletePermanent(id)
  }

  @Post(':id/rerun')
  rerun(
    @Param('id') id: string,
    @Body() body?: { conversationId?: string },
  ): Promise<{ run: GenerationRunDto; conversationId: string; createdConversation: boolean }> {
    return this.assets.rerunFromAsset(id, body)
  }
}
