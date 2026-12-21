import { BadRequestException } from '@nestjs/common'
import { buildZip, readZip } from 'agent-comfyui-workbench-core/materials'
import type { ZipEntry } from 'agent-comfyui-workbench-core/materials'
import type {
  PromptSkillDto,
  SkillActivation,
  SkillKind,
  SkillReferenceDto,
} from '@atelier/shared'
import {
  isValidSkillActivation,
  MAX_SKILL_BODY_CHARS,
  MAX_SKILL_DESC_CHARS,
  MAX_SKILL_NAME_CHARS,
  SKILL_SLUG_RE,
} from './builtin-catalog.js'

export function slugifySkillName(name: string): string {
  const ascii = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
  if (ascii && SKILL_SLUG_RE.test(ascii)) return ascii
  return `skill-${Date.now().toString(36)}`
}

export function assertValidSkillSlug(rawId: string): string {
  const id = rawId.trim().toLowerCase()
  if (!SKILL_SLUG_RE.test(id)) {
    throw new BadRequestException('ID 仅支持小写字母、数字和连字符，且须以字母或数字开头（1–48 字符）')
  }
  return id
}

export function validateSkillFields(fields: { name: string; description: string; body: string }): void {
  const name = fields.name.trim()
  if (!name || name.length > MAX_SKILL_NAME_CHARS) {
    throw new BadRequestException(`名称长度必须为 1–${MAX_SKILL_NAME_CHARS} 字符`)
  }
  if (fields.description.trim().length > MAX_SKILL_DESC_CHARS) {
    throw new BadRequestException(`简介长度不能超过 ${MAX_SKILL_DESC_CHARS} 字符`)
  }
  const body = fields.body.trim()
  if (!body || body.length > MAX_SKILL_BODY_CHARS) {
    throw new BadRequestException(`正文长度必须为 1–${MAX_SKILL_BODY_CHARS} 字符`)
  }
}

export const MAX_SKILL_REFERENCES = 12
export const MAX_REFERENCE_CONTENT_CHARS = 32_768
export const MAX_REFERENCE_DESC_CHARS = 200
export const MAX_BUNDLE_UPLOAD_BYTES = 2 * 1024 * 1024
export const MAX_BUNDLE_UNCOMPRESSED_BYTES = 1024 * 1024

const REF_SEGMENT_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/
const ALLOWED_REF_EXT_RE = /\.(md|txt|json|ya?ml)$/i

export function normalizeReferencePath(rawPath: string): string {
  const cleaned = rawPath.trim().replace(/\\/g, '/').replace(/^\/+/, '')
  const prefixed = cleaned.startsWith('references/') ? cleaned : `references/${cleaned}`
  const segments = prefixed.split('/')
  if (segments.length < 2 || segments.length > 4 || segments[0] !== 'references') {
    throw new BadRequestException(`参考文档路径无效：${rawPath}（必须位于 references/ 下且最多 3 级目录）`)
  }
  for (let i = 1; i < segments.length; i += 1) {
    const seg = segments[i]!
    if (seg === '.' || seg === '..' || !REF_SEGMENT_RE.test(seg)) {
      throw new BadRequestException(`参考文档路径包含非法片段：${rawPath}`)
    }
  }
  if (!ALLOWED_REF_EXT_RE.test(segments[segments.length - 1]!)) {
    throw new BadRequestException(`参考文档仅支持纯文本格式（.md / .txt / .json / .yaml）：${rawPath}`)
  }
  return segments.join('/')
}

export function normalizeAndValidateReferences(raw: unknown): SkillReferenceDto[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) {
    throw new BadRequestException('references 必须是数组')
  }
  if (raw.length > MAX_SKILL_REFERENCES) {
    throw new BadRequestException(`单个技能或模式最多附加 ${MAX_SKILL_REFERENCES} 篇参考文档`)
  }
  const seen = new Set<string>()
  const out: SkillReferenceDto[] = []
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i]
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new BadRequestException(`references[${i}] 必须是对象`)
    }
    const rec = item as Record<string, unknown>
    if (typeof rec.path !== 'string' || rec.path.trim() === '') {
      throw new BadRequestException(`references[${i}].path 不能为空`)
    }
    const normPath = normalizeReferencePath(rec.path)
    const lowerKey = normPath.toLowerCase()
    if (seen.has(lowerKey)) {
      throw new BadRequestException(`参考文档路径重复：${normPath}`)
    }
    seen.add(lowerKey)

    if (typeof rec.content !== 'string' || rec.content.trim() === '') {
      throw new BadRequestException(`参考文档 ${normPath} 正文不能为空`)
    }
    if (rec.content.length > MAX_REFERENCE_CONTENT_CHARS) {
      throw new BadRequestException(`参考文档 ${normPath} 超过 ${MAX_REFERENCE_CONTENT_CHARS} 字符上限`)
    }

    let description: string | undefined
    if (rec.description !== undefined && rec.description !== null) {
      if (typeof rec.description !== 'string') {
        throw new BadRequestException(`参考文档 ${normPath} 的 description 必须是字符串`)
      }
      const cleanDesc = rec.description.replace(/[\r\n]+/g, ' ').trim()
      if (cleanDesc.length > MAX_REFERENCE_DESC_CHARS) {
        throw new BadRequestException(`参考文档 ${normPath} 简介不能超过 ${MAX_REFERENCE_DESC_CHARS} 字符`)
      }
      if (cleanDesc) description = cleanDesc
    }

    out.push({
      path: normPath,
      ...(description ? { description } : {}),
      content: rec.content,
    })
  }
  return out
}

function yamlScalar(value: string): string {
  return JSON.stringify(value.replace(/[\r\n]+/g, ' ').trim())
}

export function renderSkillMarkdown(skill: PromptSkillDto): string {
  const lines = [
    '---',
    `id: ${yamlScalar(skill.id)}`,
    `kind: ${yamlScalar(skill.kind)}`,
    `name: ${yamlScalar(skill.name)}`,
    `description: ${yamlScalar(skill.description)}`,
    ...(skill.kind === 'general' ? [`activation: ${yamlScalar(skill.activation)}`] : []),
    '---',
    '',
    skill.body.trim(),
    '',
  ]
  return lines.join('\n')
}

function unquoteYamlValue(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (typeof parsed === 'string') return parsed
    } catch {
      return trimmed.slice(1, -1)
    }
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'")
  }
  return trimmed
}

export interface ParsedSkillDocument {
  id?: string
  kind?: SkillKind
  name: string
  description: string
  body: string
  activation?: SkillActivation
}

export function parseSkillMarkdown(rawText: string, fallbackName: string): ParsedSkillDocument {
  const normalized = rawText.replace(/\r\n/g, '\n')
  const meta: Record<string, string> = {}
  let body = normalized

  if (normalized.startsWith('---\n')) {
    const endIdx = normalized.indexOf('\n---', 4)
    if (endIdx !== -1) {
      const header = normalized.slice(4, endIdx)
      for (const line of header.split('\n')) {
        const colonIdx = line.indexOf(':')
        if (colonIdx <= 0) continue
        const key = line.slice(0, colonIdx).trim().toLowerCase()
        const val = unquoteYamlValue(line.slice(colonIdx + 1))
        if (key && val !== '') meta[key] = val
      }
      body = normalized.slice(endIdx + 4).replace(/^\n+/, '')
    }
  }

  const trimmedBody = body.trim()
  if (!trimmedBody) {
    throw new BadRequestException('SKILL.md 正文不能为空')
  }

  const headingMatch = trimmedBody.match(/^#\s+(.+)$/m)
  const inferredName = meta.name || headingMatch?.[1]?.trim() || fallbackName
  const rawKind = meta.kind
  const kind: SkillKind | undefined = rawKind === 'general' || rawKind === 'mode' ? rawKind : undefined
  const activation = isValidSkillActivation(meta.activation) ? meta.activation : undefined
  const rawId = meta.id?.trim().toLowerCase()
  const id = rawId && SKILL_SLUG_RE.test(rawId) ? rawId : undefined

  return {
    ...(id ? { id } : {}),
    ...(kind ? { kind } : {}),
    name: inferredName.slice(0, 60),
    description: (meta.description ?? '').slice(0, 240),
    body: trimmedBody,
    ...(activation ? { activation } : {}),
  }
}

export function exportSkillToMarkdown(skill: PromptSkillDto): {
  filename: string
  contentType: string
  buffer: Buffer
} {
  return {
    filename: `${skill.id}.md`,
    contentType: 'text/markdown; charset=utf-8',
    buffer: Buffer.from(renderSkillMarkdown(skill), 'utf8'),
  }
}

export function exportSkillToZip(skill: PromptSkillDto): {
  filename: string
  contentType: string
  buffer: Buffer
} {
  const entries: ZipEntry[] = [
    { name: `${skill.id}/SKILL.md`, data: Buffer.from(renderSkillMarkdown(skill), 'utf8') },
  ]
  for (const ref of skill.references) {
    const normPath = normalizeReferencePath(ref.path)
    entries.push({
      name: `${skill.id}/${normPath}`,
      data: Buffer.from(ref.content, 'utf8'),
    })
  }
  return {
    filename: `${skill.id}.zip`,
    contentType: 'application/zip',
    buffer: buildZip(entries),
  }
}

function isLikelyTextBuffer(buf: Buffer): boolean {
  const len = Math.min(buf.length, 4096)
  for (let i = 0; i < len; i += 1) {
    if (buf[i] === 0) return false
  }
  return true
}

function inferRefDescription(content: string): string | undefined {
  for (const line of content.replace(/\r\n/g, '\n').split('\n')) {
    const clean = line.replace(/^#+\s*/, '').trim()
    if (clean) return clean.slice(0, 120)
  }
  return undefined
}

export function parseUploadedSkillFile(
  file: { buffer: Buffer; originalname?: string },
  fallbackKind: SkillKind,
): {
  id?: string
  kind: SkillKind
  name: string
  description: string
  body: string
  activation?: SkillActivation
  references: SkillReferenceDto[]
} {
  const { buffer } = file
  if (!buffer || buffer.length === 0) {
    throw new BadRequestException('上传的文件为空')
  }
  if (buffer.length > MAX_BUNDLE_UPLOAD_BYTES) {
    throw new BadRequestException('导入包体积超过 2MB 限制')
  }

  const baseFilename = (file.originalname ?? 'skill')
    .replace(/\.(zip|md|txt)$/i, '')
    .trim() || 'imported-skill'

  const isZip = buffer.length >= 2 && buffer[0] === 0x50 && buffer[1] === 0x4b
  if (!isZip) {
    if (!isLikelyTextBuffer(buffer)) {
      throw new BadRequestException('仅支持导入 .zip 技能包或纯文本 .md/.txt 文件')
    }
    const parsed = parseSkillMarkdown(buffer.toString('utf8'), baseFilename)
    const fallbackId = baseFilename.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    return {
      ...parsed,
      id: parsed.id ?? (SKILL_SLUG_RE.test(fallbackId) ? fallbackId : undefined),
      kind: parsed.kind ?? fallbackKind,
      references: [],
    }
  }

  let zipEntries: ZipEntry[]
  try {
    zipEntries = readZip(buffer)
  } catch (err) {
    throw new BadRequestException(`ZIP 包解析失败：${err instanceof Error ? err.message : String(err)}`)
  }

  let totalBytes = 0
  for (const entry of zipEntries) {
    totalBytes += entry.data.length
    if (totalBytes > MAX_BUNDLE_UNCOMPRESSED_BYTES) {
      throw new BadRequestException('ZIP 解压后文本总体积超过 1MB 安全上限')
    }
  }

  const cleanEntries = zipEntries
    .map(e => ({ name: e.name.replace(/\\/g, '/').replace(/^\/+/, ''), data: e.data }))
    .filter(e => e.name !== '' && !e.name.endsWith('/') && !e.name.startsWith('__MACOSX/'))

  const rootSkill = cleanEntries.find(e => e.name.toLowerCase() === 'skill.md')
  const nestedSkill = rootSkill ?? cleanEntries.find(e => {
    const parts = e.name.split('/')
    return parts.length === 2 && parts[1]!.toLowerCase() === 'skill.md'
  })
  if (!nestedSkill) {
    throw new BadRequestException('ZIP 包内未找到 SKILL.md（需位于根目录或单层子目录下）')
  }

  const prefix = nestedSkill.name.includes('/')
    ? nestedSkill.name.slice(0, nestedSkill.name.indexOf('/') + 1)
    : ''
  const topDirSlug = prefix ? prefix.slice(0, -1).toLowerCase() : baseFilename.toLowerCase()

  if (!isLikelyTextBuffer(nestedSkill.data)) {
    throw new BadRequestException('SKILL.md 不是合法的 UTF-8 文本')
  }
  const parsed = parseSkillMarkdown(nestedSkill.data.toString('utf8'), topDirSlug || baseFilename)

  const rawRefs: SkillReferenceDto[] = []
  for (const entry of cleanEntries) {
    if (entry === nestedSkill) continue
    if (prefix && !entry.name.startsWith(prefix)) continue
    const rel = prefix ? entry.name.slice(prefix.length) : entry.name
    if (!rel.startsWith('references/')) continue
    if (!isLikelyTextBuffer(entry.data)) {
      throw new BadRequestException(`参考文档 ${rel} 包含二进制数据，仅支持纯文本参考文档`)
    }
    const content = entry.data.toString('utf8')
    rawRefs.push({
      path: rel,
      description: inferRefDescription(content),
      content,
    })
  }

  const references = normalizeAndValidateReferences(rawRefs)
  const fallbackId = topDirSlug.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return {
    ...parsed,
    id: parsed.id ?? (SKILL_SLUG_RE.test(fallbackId) ? fallbackId : undefined),
    kind: parsed.kind ?? fallbackKind,
    references,
  }
}

export function formatReferencesIndex(
  skillId: string,
  references: readonly SkillReferenceDto[] | undefined,
): string {
  if (!references || references.length === 0) return ''
  const sorted = [...references].sort((a, b) => a.path.localeCompare(b.path))
  const lines = [
    `可用参考文档（按需调用 \`atelier_read_skill({ skillId: "${skillId}", referencePath })\` 读取）：`,
    ...sorted.map(r => `- \`${r.path}\`${r.description ? `: ${r.description}` : ''}`),
  ]
  return lines.join('\n')
}
