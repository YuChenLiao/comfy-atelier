import fs from 'node:fs'
import path from 'node:path'
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common'
import type { AssetItemDto } from '@atelier/shared'

export const MAX_ZIP_EXPORT_ASSETS = 100
export const MAX_ZIP_EXPORT_BYTES = 256 * 1024 * 1024 // 256 MB
const MAX_CONCURRENT_ZIP_EXPORTS = 2

let activeZipExports = 0

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const PNG_STRIPPED_CHUNKS = new Set(['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME'])
const WINDOWS_RESERVED_STEM_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i

function isPngBuffer(buf: Buffer): boolean {
  return buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIGNATURE)
}

function isJpegBuffer(buf: Buffer): boolean {
  return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff
}

function isWebpBuffer(buf: Buffer): boolean {
  return buf.length >= 12
    && buf.subarray(0, 4).toString('ascii') === 'RIFF'
    && buf.subarray(8, 12).toString('ascii') === 'WEBP'
}

/**
 * Losslessly strips ComfyUI/A1111 text & EXIF metadata chunks from a PNG buffer
 * without re-encoding IDAT pixel data. Returns the original buffer untouched if
 * the input is not a valid PNG or is malformed/truncated.
 */
export function stripPngMetadata(input: Buffer): Buffer {
  if (!isPngBuffer(input)) return input
  const kept: Buffer[] = [PNG_SIGNATURE]
  let offset = 8
  let sawIend = false

  while (offset + 12 <= input.length) {
    const length = input.readUInt32BE(offset)
    const chunkTotal = 12 + length
    if (length > 0x7fffffff || offset + chunkTotal > input.length) {
      return input
    }
    const type = input.subarray(offset + 4, offset + 8).toString('ascii')
    if (!PNG_STRIPPED_CHUNKS.has(type)) {
      kept.push(input.subarray(offset, offset + chunkTotal))
    }
    offset += chunkTotal
    if (type === 'IEND') {
      sawIend = true
      break
    }
  }

  if (!sawIend) return input
  return Buffer.concat(kept)
}

/**
 * Sniffs file magic bytes (rather than trusting extension) to strip image metadata.
 */
export async function stripImageMetadata(buf: Buffer): Promise<Buffer> {
  if (isPngBuffer(buf)) {
    return stripPngMetadata(buf)
  }
  if (isJpegBuffer(buf) || isWebpBuffer(buf)) {
    try {
      const mod = await import('sharp')
      const sharpFn = mod.default
      return await sharpFn(buf, { animated: isWebpBuffer(buf) }).rotate().toBuffer()
    } catch {
      return buf
    }
  }
  return buf
}

// IEEE 802.3 CRC-32 lookup table for standard ZIP archives.
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i += 1) {
    let c = i
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    }
    table[i] = c >>> 0
  }
  return table
})()

export function crc32(buf: Buffer): number {
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function toDosTimeDate(rawDate: Date): { time: number; date: number } {
  const date = Number.isNaN(rawDate.getTime()) ? new Date() : rawDate
  const year = Math.max(1980, Math.min(2107, date.getFullYear()))
  const month = date.getMonth() + 1
  const day = date.getDate()
  const hours = date.getHours()
  const minutes = date.getMinutes()
  const seconds = Math.floor(date.getSeconds() / 2)
  return {
    time: (hours << 11) | (minutes << 5) | seconds,
    date: ((year - 1980) << 9) | (month << 5) | day,
  }
}

export interface ZipEntryInput {
  name: string
  data: Buffer
  mtime?: Date
}

/**
 * Pure Node.js ZIP STORE (method 0) archive builder with UTF-8 filename flag (0x0800)
 * and ZIP32 overflow bounds checks.
 */
export function buildStoreZip(entries: ZipEntryInput[]): Buffer {
  if (entries.length > 0xffff) {
    throw new BadRequestException('ZIP 文件数量超过 ZIP32 上限')
  }
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let localOffset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    if (nameBuf.length > 0xffff) {
      throw new BadRequestException('ZIP 条目文件名过长')
    }
    const data = entry.data
    const size = data.length
    if (size > 0xffffffff || localOffset > 0xffffffff) {
      throw new BadRequestException('ZIP 文件体积超过 ZIP32 4GB 上限')
    }
    const checksum = crc32(data)
    const { time, date } = toDosTimeDate(entry.mtime ?? new Date())

    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0)
    localHeader.writeUInt16LE(20, 4)
    localHeader.writeUInt16LE(0x0800, 6)
    localHeader.writeUInt16LE(0, 8)
    localHeader.writeUInt16LE(time, 10)
    localHeader.writeUInt16LE(date, 12)
    localHeader.writeUInt32LE(checksum, 14)
    localHeader.writeUInt32LE(size, 18)
    localHeader.writeUInt32LE(size, 22)
    localHeader.writeUInt16LE(nameBuf.length, 26)
    localHeader.writeUInt16LE(0, 28)

    localParts.push(localHeader, nameBuf, data)

    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(0x02014b50, 0)
    centralHeader.writeUInt16LE(20, 4)
    centralHeader.writeUInt16LE(20, 6)
    centralHeader.writeUInt16LE(0x0800, 8)
    centralHeader.writeUInt16LE(0, 10)
    centralHeader.writeUInt16LE(time, 12)
    centralHeader.writeUInt16LE(date, 14)
    centralHeader.writeUInt32LE(checksum, 16)
    centralHeader.writeUInt32LE(size, 20)
    centralHeader.writeUInt32LE(size, 24)
    centralHeader.writeUInt16LE(nameBuf.length, 28)
    centralHeader.writeUInt16LE(0, 30)
    centralHeader.writeUInt16LE(0, 32)
    centralHeader.writeUInt16LE(0, 34)
    centralHeader.writeUInt16LE(0, 36)
    centralHeader.writeUInt32LE(0, 38)
    centralHeader.writeUInt32LE(localOffset, 42)

    centralParts.push(centralHeader, nameBuf)
    localOffset += localHeader.length + nameBuf.length + size
  }

  const centralDirSize = centralParts.reduce((acc, b) => acc + b.length, 0)
  if (localOffset > 0xffffffff || centralDirSize > 0xffffffff) {
    throw new BadRequestException('ZIP 归档总大小超过 ZIP32 上限')
  }
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralDirSize, 12)
  eocd.writeUInt32LE(localOffset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, ...centralParts, eocd])
}

function truncateUtf8(str: string, maxBytes: number): string {
  if (Buffer.byteLength(str, 'utf8') <= maxBytes) return str
  let out = ''
  let bytes = 0
  for (const ch of str) {
    const chBytes = Buffer.byteLength(ch, 'utf8')
    if (bytes + chBytes > maxBytes) break
    out += ch
    bytes += chBytes
  }
  return out || 'asset'
}

export function sanitizeZipEntryName(rawName: string, usedLower: Set<string>): string {
  const cleaned = path.basename(rawName || 'asset')
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_')
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '')
    .trim() || 'asset'
  const ext = path.extname(cleaned)
  let stem = ext ? cleaned.slice(0, -ext.length) : cleaned
  stem = stem.replace(/[. ]+$/, '') || 'asset'
  if (WINDOWS_RESERVED_STEM_RE.test(stem)) stem = `_${stem}`
  stem = truncateUtf8(stem, 180)
  const safeExt = truncateUtf8(ext, 20)

  let candidate = `${stem}${safeExt}`
  let seq = 2
  while (usedLower.has(candidate.toLowerCase())) {
    candidate = `${stem} (${seq})${safeExt}`
    seq += 1
  }
  usedLower.add(candidate.toLowerCase())
  return candidate
}

export async function exportAssetsToZip(opts: {
  assets: AssetItemDto[]
  stripMetadata: boolean
  isAuthorizedPath: (filePath: string) => boolean
}): Promise<{ buffer: Buffer; exportedCount: number; skippedCount: number; filename: string }> {
  const { assets, stripMetadata, isAuthorizedPath } = opts
  if (assets.length === 0) {
    throw new NotFoundException('未找到可导出的有效资产')
  }
  if (assets.length > MAX_ZIP_EXPORT_ASSETS) {
    throw new BadRequestException(`单次最多打包下载 ${MAX_ZIP_EXPORT_ASSETS} 个资产`)
  }
  if (activeZipExports >= MAX_CONCURRENT_ZIP_EXPORTS) {
    throw new ConflictException('当前已有多个打包任务在进行中，请稍后再试')
  }

  activeZipExports += 1
  try {
    const entries: ZipEntryInput[] = []
    const usedLower = new Set<string>()
    let totalBytes = 0
    let skippedCount = 0

    for (const item of assets) {
      if (!isAuthorizedPath(item.filePath)) {
        skippedCount += 1
        continue
      }
      let fh: fs.promises.FileHandle | null = null
      let raw: Buffer
      let mtime: Date
      try {
        fh = await fs.promises.open(item.filePath, 'r')
        const stat = await fh.stat()
        if (!stat.isFile()) {
          skippedCount += 1
          continue
        }
        if (totalBytes + stat.size > MAX_ZIP_EXPORT_BYTES) {
          throw new BadRequestException('所选文件总大小超过 256MB 上限，请分批下载')
        }
        raw = await fh.readFile()
        mtime = stat.mtime
      } catch (err) {
        if (err instanceof BadRequestException) throw err
        skippedCount += 1
        continue
      } finally {
        await fh?.close().catch(() => {})
      }

      const data = stripMetadata ? await stripImageMetadata(raw) : raw
      totalBytes += data.length
      if (totalBytes > MAX_ZIP_EXPORT_BYTES) {
        throw new BadRequestException('所选文件总大小超过 256MB 上限，请分批下载')
      }
      entries.push({
        name: sanitizeZipEntryName(item.fileName || path.basename(item.filePath), usedLower),
        data,
        mtime,
      })
    }

    if (entries.length === 0) {
      throw new NotFoundException('所选资产对应的本地文件均不存在或未通过路径授权')
    }

    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
    const suffix = stripMetadata ? '-clean' : ''
    return {
      buffer: buildStoreZip(entries),
      exportedCount: entries.length,
      skippedCount,
      filename: `atelier-assets-${stamp}${suffix}.zip`,
    }
  } finally {
    activeZipExports = Math.max(0, activeZipExports - 1)
  }
}
