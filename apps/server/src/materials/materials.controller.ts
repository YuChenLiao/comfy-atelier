import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Res,
  UploadedFile,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common'
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express'
import type { Response } from 'express'
import { memoryStorage } from 'multer'
import { isMaterialRole } from 'agent-comfyui-workbench-core/materials'
import type { MaterialRole } from 'agent-comfyui-workbench-core/materials'
import type {
  MaterialCollectionHitDto,
  MaterialHitDto,
  MaterialImportResult,
  MaterialPackManifestDto,
  MaterialSearchResponse,
} from '@atelier/shared'
import { MaterialsService } from './materials.service.js'
import type { CreatePersonalEntryPayload, UpdatePersonalEntryPayload, UploadedSlotImage } from './materials.service.js'

const MAX_ENTRY_IMAGE_BYTES = 16 * 1024 * 1024
const MAX_IMPORT_BYTES = 64 * 1024 * 1024

interface UploadedFileLike {
  originalname: string
  mimetype: string
  buffer: Buffer
}

function parseMetadataJson(raw: unknown): Record<string, unknown> {
  if (typeof raw === 'string') {
    if (raw.trim() === '') return {}
    try {
      const parsed: unknown = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new BadRequestException('metadata 必须是 JSON 对象')
      }
      return parsed as Record<string, unknown>
    } catch (err) {
      if (err instanceof BadRequestException) throw err
      throw new BadRequestException('metadata 不是合法的 JSON')
    }
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>
  }
  return {}
}

function buildUploadedSlotImages(
  files: UploadedFileLike[] | undefined,
  slotMeta: unknown,
): UploadedSlotImage[] {
  if (!files || files.length === 0) return []
  const metas = Array.isArray(slotMeta) ? slotMeta : []
  return files.map((file, i) => {
    const m = metas[i] && typeof metas[i] === 'object' ? (metas[i] as Record<string, unknown>) : {}
    const slot = typeof m.slot === 'string' && m.slot.trim() !== '' ? m.slot.trim() : `img_${i + 1}`
    const label = typeof m.label === 'string' && m.label.trim() !== '' ? m.label.trim() : `图 ${i + 1}`
    return { slot, label, buffer: file.buffer }
  })
}

@Controller('api/materials')
export class MaterialsController {
  constructor(@Inject(MaterialsService) private readonly materials: MaterialsService) {}

  @Get('packs')
  packs(): { packs: MaterialPackManifestDto[] } {
    return { packs: this.materials.listPacks() }
  }

  @Get('search')
  search(
    @Query('pack') pack?: string,
    @Query('q') q?: string,
    @Query('role') roleRaw?: string,
    @Query('category') category?: string,
    @Query('subcategory') subcategory?: string,
    @Query('safe') safe?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): MaterialSearchResponse {
    const cleanRole = (roleRaw ?? '').trim()
    if (cleanRole !== '' && !isMaterialRole(cleanRole)) {
      throw new BadRequestException(`无效的角色筛选：${cleanRole}`)
    }
    return this.materials.search({
      pack: (pack ?? 'all').trim() || 'all',
      query: q ?? '',
      role: cleanRole === '' ? '' : (cleanRole as MaterialRole),
      category: category ?? '',
      subcategory: subcategory ?? '',
      onlySafe: safe === '1' || safe === 'true',
      limit: Number.parseInt(limit ?? '40', 10) || 40,
      offset: Number.parseInt(offset ?? '0', 10) || 0,
    })
  }

  @Get('entry')
  entry(@Query('ref') ref?: string): { entry: MaterialHitDto } {
    if (!ref?.trim()) throw new BadRequestException('缺少 ref 参数')
    return { entry: this.materials.getEntry(ref.trim()) }
  }

  @Get('collection')
  collection(@Query('ref') ref?: string): { collection: MaterialCollectionHitDto } {
    if (!ref?.trim()) throw new BadRequestException('缺少 ref 参数')
    return { collection: this.materials.getCollection(ref.trim()) }
  }

  @Get('collections')
  collections(
    @Query('pack') pack?: string,
    @Query('q') q?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ): { items: MaterialCollectionHitDto[]; total: number } {
    return this.materials.listCollections({
      pack: (pack ?? 'all').trim() || 'all',
      query: q ?? '',
      limit: Number.parseInt(limit ?? '100', 10) || 100,
      offset: Number.parseInt(offset ?? '0', 10) || 0,
    })
  }

  @Get('image')
  async image(
    @Res() res: Response,
    @Query('ref') ref?: string,
    @Query('slot') slot?: string,
    @Query('size') size?: string,
    @Query('pack') pack?: string,
    @Query('file') file?: string,
  ): Promise<void> {
    const img = await this.materials.fetchImage({
      ...(ref ? { ref: ref.trim() } : {}),
      ...(slot ? { slot: slot.trim() } : {}),
      size: size === 'full' ? 'full' : 'thumb',
      ...(pack ? { pack: pack.trim() } : {}),
      ...(file ? { file: file.trim() } : {}),
    })
    res.setHeader('Content-Type', img.mediaType)
    res.setHeader('Cache-Control', img.from === 'local' ? 'no-cache' : 'private, max-age=86400')
    res.send(img.buffer)
  }

  @Post('personal/entries')
  @UseInterceptors(FilesInterceptor('files', 8, {
    storage: memoryStorage(),
    limits: { fileSize: MAX_ENTRY_IMAGE_BYTES },
  }))
  createPersonalEntry(
    @Body() body: Record<string, unknown>,
    @UploadedFiles() files?: UploadedFileLike[],
  ): Promise<{ entry: MaterialHitDto; note?: string }> {
    const meta = body && 'metadata' in body ? parseMetadataJson(body.metadata) : parseMetadataJson(body)
    const images = buildUploadedSlotImages(files, meta.fileSlots)
    const payload: CreatePersonalEntryPayload = {
      ...(typeof meta.id === 'string' ? { id: meta.id } : {}),
      ...(typeof meta.role === 'string' ? { role: meta.role as MaterialRole } : {}),
      name: typeof meta.name === 'string' ? meta.name : '',
      ...(typeof meta.en === 'string' ? { en: meta.en } : {}),
      ...(typeof meta.subtitle === 'string' ? { subtitle: meta.subtitle } : {}),
      ...(typeof meta.description === 'string' ? { description: meta.description } : {}),
      ...(Array.isArray(meta.taxonomy) ? { taxonomy: meta.taxonomy as string[] } : {}),
      ...(Array.isArray(meta.tags) ? { tags: meta.tags as string[] } : {}),
      ...(typeof meta.prompt === 'string' ? { prompt: meta.prompt } : {}),
      ...(typeof meta.negativePrompt === 'string' ? { negativePrompt: meta.negativePrompt } : {}),
      ...(typeof meta.adult === 'boolean' ? { adult: meta.adult } : {}),
      ...(meta.extra && typeof meta.extra === 'object' ? { extra: meta.extra as Record<string, unknown> } : {}),
      ...(images.length > 0 ? { images } : {}),
      ...(typeof meta.fromAssetId === 'string' ? { fromAssetId: meta.fromAssetId } : {}),
      ...(typeof meta.fromAssetSlot === 'string' ? { fromAssetSlot: meta.fromAssetSlot } : {}),
      ...(typeof meta.fromAssetLabel === 'string' ? { fromAssetLabel: meta.fromAssetLabel } : {}),
      ...(typeof meta.fromMaterialRef === 'string' ? { fromMaterialRef: meta.fromMaterialRef } : {}),
      ...(typeof meta.fromMaterialSlot === 'string' ? { fromMaterialSlot: meta.fromMaterialSlot } : {}),
    }
    return this.materials.createPersonalEntry(payload)
  }

  @Put('personal/entries/:id')
  @UseInterceptors(FilesInterceptor('files', 8, {
    storage: memoryStorage(),
    limits: { fileSize: MAX_ENTRY_IMAGE_BYTES },
  }))
  updatePersonalEntry(
    @Param('id') id: string,
    @Body() body: Record<string, unknown>,
    @UploadedFiles() files?: UploadedFileLike[],
  ): Promise<MaterialHitDto> {
    const meta = body && 'metadata' in body ? parseMetadataJson(body.metadata) : parseMetadataJson(body)
    const putImages = buildUploadedSlotImages(files, meta.fileSlots)
    const patch: UpdatePersonalEntryPayload = {
      ...(typeof meta.role === 'string' ? { role: meta.role as MaterialRole } : {}),
      ...(typeof meta.name === 'string' ? { name: meta.name } : {}),
      ...(typeof meta.en === 'string' ? { en: meta.en } : {}),
      ...(typeof meta.subtitle === 'string' ? { subtitle: meta.subtitle } : {}),
      ...(typeof meta.description === 'string' ? { description: meta.description } : {}),
      ...(Array.isArray(meta.taxonomy) ? { taxonomy: meta.taxonomy as string[] } : {}),
      ...(Array.isArray(meta.tags) ? { tags: meta.tags as string[] } : {}),
      ...(typeof meta.prompt === 'string' ? { prompt: meta.prompt } : {}),
      ...(typeof meta.negativePrompt === 'string' ? { negativePrompt: meta.negativePrompt } : {}),
      ...(typeof meta.adult === 'boolean' ? { adult: meta.adult } : {}),
      ...(meta.extra && typeof meta.extra === 'object' ? { extra: meta.extra as Record<string, unknown> } : {}),
      ...(Array.isArray(meta.removeSlots) ? { removeSlots: meta.removeSlots as string[] } : {}),
      ...(putImages.length > 0 ? { putImages } : {}),
    }
    return this.materials.updatePersonalEntry(id, patch)
  }

  @Delete('personal/entries/:id')
  deletePersonalEntry(@Param('id') id: string): Promise<{ ok: true }> {
    return this.materials.deletePersonalEntry(id)
  }

  @Post('personal/collections')
  upsertPersonalCollection(
    @Body() body: {
      id?: string
      name: string
      description?: string
      palette?: string
      refs?: string[]
      prompt?: string
    },
  ): Promise<MaterialCollectionHitDto> {
    return this.materials.upsertPersonalCollection(body)
  }

  @Delete('personal/collections/:id')
  deletePersonalCollection(@Param('id') id: string): Promise<{ ok: true }> {
    return this.materials.deletePersonalCollection(id)
  }

  @Get('personal/export')
  exportPersonal(@Res() res: Response): void {
    const zip = this.materials.exportPersonalZip()
    res.setHeader('Content-Type', 'application/zip')
    res.setHeader('Content-Disposition', 'attachment; filename="atelier-personal-materials.zip"')
    res.send(zip)
  }

  @Post('personal/import')
  @UseInterceptors(FileInterceptor('file', {
    storage: memoryStorage(),
    limits: { fileSize: MAX_IMPORT_BYTES },
  }))
  importPersonal(
    @UploadedFile() file: UploadedFileLike | undefined,
    @Query('mode') modeRaw?: string,
  ): Promise<MaterialImportResult> {
    if (!file?.buffer || file.buffer.length === 0) {
      throw new BadRequestException('请上传 ZIP 或 JSON 素材包文件（字段名 file）')
    }
    const mode = modeRaw === 'rename' ? 'rename' : 'merge'
    return this.materials.importPersonalBundle(file.buffer, mode)
  }
}
