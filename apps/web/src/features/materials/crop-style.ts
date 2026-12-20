import type { CSSProperties } from 'react'
import type {
  MaterialCollectionHitDto,
  MaterialCropDto,
  MaterialHitDto,
  MaterialMediaDto,
  MaterialRole,
} from '@atelier/shared'
import { api } from '../../api/client.js'

export const MATERIAL_ROLE_LABELS: Record<MaterialRole, string> = {
  character: '角色',
  pose: '姿势',
  costume: '衣装',
  style: '画风',
  detail: '细节',
  scene: '场景',
  prompt: '提示词',
  other: '其他',
}

export interface MaterialRefSelection {
  ref: string
  kind: 'entry' | 'collection'
  packId: string
  packName: string
  name: string
  role?: MaterialRole
  slot?: string
  slotLabel?: string
  hasImage: boolean
  imageUrl?: string
  crop?: MaterialCropDto
}

export function materialRefKey(item: { kind?: string; ref: string; slot?: string }): string {
  return `${item.kind ?? 'entry'}:${item.ref}:${item.slot ?? ''}`
}

export function buildMaterialMediaUrl(
  item: Pick<MaterialHitDto, 'packId' | 'ref' | 'extra'>,
  media: MaterialMediaDto,
  size: 'thumb' | 'full' = 'thumb',
): string {
  const version = item.packId === 'personal' && typeof item.extra?.updatedAt === 'string'
    ? item.extra.updatedAt
    : undefined
  if (media.crop) {
    const file = size === 'full' ? media.full : media.thumb
    return api.materialImageUrl({ pack: item.packId, file })
  }
  return api.materialImageUrl({
    ref: item.ref,
    slot: media.slot,
    size,
    ...(version ? { v: version } : {}),
  })
}

export function cropViewportStyle(
  url: string,
  crop: MaterialCropDto,
  aspect?: number,
): CSSProperties {
  if (crop.kind === 'grid') {
    const posX = crop.cols > 1 ? (crop.col / (crop.cols - 1)) * 100 : 0
    const posY = crop.rows > 1 ? (crop.row / (crop.rows - 1)) * 100 : 0
    return {
      backgroundImage: `url("${url}")`,
      backgroundSize: `${crop.cols * 100}% ${crop.rows * 100}%`,
      backgroundPosition: `${posX}% ${posY}%`,
      backgroundRepeat: 'no-repeat',
      ...(aspect ? { aspectRatio: String(aspect) } : { aspectRatio: '1 / 1' }),
    }
  }
  const sizeX = (crop.sheetW / crop.w) * 100
  const sizeY = (crop.sheetH / crop.h) * 100
  const denomX = crop.sheetW - crop.w
  const denomY = crop.sheetH - crop.h
  const posX = denomX > 0 ? (crop.x / denomX) * 100 : 0
  const posY = denomY > 0 ? (crop.y / denomY) * 100 : 0
  return {
    backgroundImage: `url("${url}")`,
    backgroundSize: `${sizeX}% ${sizeY}%`,
    backgroundPosition: `${posX}% ${posY}%`,
    backgroundRepeat: 'no-repeat',
    aspectRatio: `${crop.w} / ${crop.h}`,
  }
}

export function entryToRefSelection(item: MaterialHitDto, slot?: string): MaterialRefSelection {
  const chosen = (slot ? item.media.find(m => m.slot === slot) : undefined) ?? item.media[0]
  return {
    ref: item.ref,
    kind: 'entry',
    packId: item.packId,
    packName: item.packName,
    name: item.name,
    role: item.role,
    ...(chosen ? {
      slot: chosen.slot,
      slotLabel: chosen.label,
      hasImage: true,
      imageUrl: buildMaterialMediaUrl(item, chosen, 'thumb'),
      ...(chosen.crop ? { crop: chosen.crop } : {}),
    } : { hasImage: false }),
  }
}

export function collectionToRefSelection(col: MaterialCollectionHitDto): MaterialRefSelection {
  return {
    ref: col.ref,
    kind: 'collection',
    packId: col.packId,
    packName: col.packName,
    name: col.name,
    hasImage: false,
  }
}
