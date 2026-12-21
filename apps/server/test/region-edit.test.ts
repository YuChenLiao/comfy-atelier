import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import sharp from 'sharp'
import type { MessageDto, RegionEditPart } from '@atelier/shared'
import { sanitizeHistoryMedia } from '../src/agent/agent-prompts.js'
import { computeNextCompactWatermark } from '../src/agent/context-compactor.js'
import { detectRequiredGroupsFromHistory } from '../src/agent/tool-loader.js'
import { resolveTurnInputParts } from '../src/agent/turn-input-resolver.js'
import { prepareHistoryInlineImages } from '../src/agent/turn-media-prep.js'
import type { AssetsService } from '../src/assets/assets.service.js'
import { parseChatRequest } from '../src/chat/chat-request.js'
import { buildDeepSeekMessages } from '../src/llm/deepseek.adapter.js'
import { buildGeminiContents } from '../src/llm/gemini.adapter.js'
import type { WorkbenchService } from '../src/workbench/workbench.service.js'

const VALID_UUID = '11111111-2222-4333-8444-555555555555'

test('parseChatRequest validates regionEdits strictly (forbids path fields, enforces mode/mask/bbox consistency, accepts regionEdit-only turn)', () => {
  // Rejects forbidden path fields
  for (const key of ['path', 'basePath', 'maskPath', 'annotatedPath']) {
    assert.throws(
      () => parseChatRequest({
        text: 'edit',
        regionEdits: [{ baseAssetId: VALID_UUID, annotatedUploadId: 'u-ann', mode: 'annotate', maskCoverage: 0, bboxes: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.2 }], [key]: '/etc/passwd' }],
      }),
      /不允许直接传入本地路径/,
    )
  }

  // Rejects missing maskUploadId in inpaint mode
  assert.throws(
    () => parseChatRequest({
      text: 'inpaint',
      regionEdits: [{ baseAssetId: VALID_UUID, annotatedUploadId: 'u-ann', mode: 'inpaint', maskCoverage: 0.2, bboxes: [] }],
    }),
    /maskUploadId/,
  )

  // Rejects empty bboxes in annotate mode
  assert.throws(
    () => parseChatRequest({
      text: 'annotate',
      regionEdits: [{ baseAssetId: VALID_UUID, annotatedUploadId: 'u-ann', mode: 'annotate', maskCoverage: 0, bboxes: [] }],
    }),
    /至少需要 1 个标注框/,
  )

  // Rejects out-of-bounds bbox (x + w > 1)
  assert.throws(
    () => parseChatRequest({
      text: 'oob-box',
      regionEdits: [{ baseAssetId: VALID_UUID, annotatedUploadId: 'u-ann', mode: 'annotate', maskCoverage: 0, bboxes: [{ x: 0.8, y: 0.1, w: 0.5, h: 0.2 }] }],
    }),
    /坐标无效/,
  )

  // Accepts regionEdit-only turn (empty text) and sanitizes control chars/newlines in bbox.note
  const parsed = parseChatRequest({
    text: '',
    regionEdits: [{
      baseAssetId: VALID_UUID,
      annotatedUploadId: 'u-ann',
      mode: 'annotate',
      maskCoverage: 0,
      bboxes: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.4, note: '把右手\n改成握拳\x00' }],
    }],
  })
  assert.equal(parsed.regionEdits?.length, 1)
  assert.equal(parsed.regionEdits?.[0]?.bboxes[0]?.note, '把右手 改成握拳')
})

test('resolveTurnInputParts resolves regionEdits, swaps EXIF orientation 6 dims, rejects non-image uploads, out-of-bounds index, and trashed assets', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-m4c-'))
  try {
    const baseImg = path.join(tmpDir, 'base.jpg')
    const maskImg = path.join(tmpDir, 'mask.png')
    const annImg = path.join(tmpDir, 'ann.png')
    const smallMaskImg = path.join(tmpDir, 'mask-small.png')
    const corruptAnnImg = path.join(tmpDir, 'corrupt-ann.png')
    const fakeVideo = path.join(tmpDir, 'clip.mp4')

    // 400x200 image with EXIF orientation=6 (90° CW -> natural display is 200x400)
    await sharp({ create: { width: 400, height: 200, channels: 3, background: { r: 100, g: 120, b: 140 } } })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toFile(baseImg)
    await sharp({ create: { width: 200, height: 400, channels: 3, background: { r: 255, g: 255, b: 255 } } })
      .png()
      .toFile(maskImg)
    await sharp({ create: { width: 200, height: 400, channels: 3, background: { r: 120, g: 100, b: 100 } } })
      .png()
      .toFile(annImg)
    await sharp({ create: { width: 100, height: 100, channels: 3, background: { r: 255, g: 255, b: 255 } } })
      .png()
      .toFile(smallMaskImg)
    fs.writeFileSync(corruptAnnImg, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xde, 0xad]))
    fs.writeFileSync(fakeVideo, Buffer.from('not-an-image'))

    const uploads = new Map([
      ['u-mask', { id: 'u-mask', path: maskImg, name: 'mask.png', mime: 'image/png', size: 100 }],
      ['u-mask-small', { id: 'u-mask-small', path: smallMaskImg, name: 'mask-small.png', mime: 'image/png', size: 100 }],
      ['u-ann', { id: 'u-ann', path: annImg, name: 'ann.png', mime: 'image/png', size: 100 }],
      ['u-ann-corrupt', { id: 'u-ann-corrupt', path: corruptAnnImg, name: 'corrupt.png', mime: 'image/png', size: 10 }],
      ['u-vid', { id: 'u-vid', path: fakeVideo, name: 'clip.mp4', mime: 'video/mp4', size: 100 }],
    ])

    const wb = {
      resolveUpload: (id: string) => uploads.get(id),
      isAuthorizedPath: (p: string) => p.startsWith(tmpDir),
      getRunStatus: async (pid: string) => {
        if (pid === 'p-ok') return { promptId: pid, state: 'done', artifacts: [{ path: baseImg }] }
        if (pid === 'p-trash') return { promptId: pid, state: 'done', artifacts: [{ path: baseImg }] }
        return null
      },
    } as unknown as WorkbenchService

    const assets = {
      listAllByPromptId: async (pid: string) => {
        if (pid === 'p-ok') return [{ id: VALID_UUID, filePath: baseImg, kind: 'image', trashedAt: null }]
        if (pid === 'p-trash') return [{ id: VALID_UUID, filePath: baseImg, kind: 'image', trashedAt: '2026-01-01T00:00:00Z' }]
        return []
      },
    } as unknown as AssetsService

    // 1. Non-image maskUploadId, corrupt annotatedUploadId, and dimension-mismatched mask rejected
    const badMime = await resolveTurnInputParts(
      { text: '', regionEdits: [{ basePromptId: 'p-ok', maskUploadId: 'u-vid', annotatedUploadId: 'u-ann', mode: 'inpaint', maskCoverage: 0.2, bboxes: [] }] },
      { workbench: wb, assets },
    )
    assert.equal(badMime.ok, false)

    const badAnn = await resolveTurnInputParts(
      { text: '', regionEdits: [{ basePromptId: 'p-ok', maskUploadId: 'u-mask', annotatedUploadId: 'u-ann-corrupt', mode: 'inpaint', maskCoverage: 0.2, bboxes: [] }] },
      { workbench: wb, assets },
    )
    assert.equal(badAnn.ok, false)

    const badMaskDims = await resolveTurnInputParts(
      { text: '', regionEdits: [{ basePromptId: 'p-ok', maskUploadId: 'u-mask-small', annotatedUploadId: 'u-ann', mode: 'inpaint', maskCoverage: 0.2, bboxes: [] }] },
      { workbench: wb, assets },
    )
    assert.equal(badMaskDims.ok, false)

    // 2. Out-of-bounds baseArtifactIndex rejected (never falls back to [0])
    const oob = await resolveTurnInputParts(
      { text: '', regionEdits: [{ basePromptId: 'p-ok', baseArtifactIndex: 3, maskUploadId: 'u-mask', annotatedUploadId: 'u-ann', mode: 'inpaint', maskCoverage: 0.2, bboxes: [] }] },
      { workbench: wb, assets },
    )
    assert.equal(oob.ok, false)

    // 3. Trashed asset rejected
    const trashed = await resolveTurnInputParts(
      { text: '', regionEdits: [{ basePromptId: 'p-trash', maskUploadId: 'u-mask', annotatedUploadId: 'u-ann', mode: 'inpaint', maskCoverage: 0.2, bboxes: [] }] },
      { workbench: wb, assets },
    )
    assert.equal(trashed.ok, false)

    // 4. Valid promptId resolves with EXIF-swapped width=200, height=400 and enriches assetId
    const okRes = await resolveTurnInputParts(
      {
        text: '修一下手',
        regionEdits: [{
          basePromptId: 'p-ok',
          baseArtifactIndex: 0,
          maskUploadId: 'u-mask',
          annotatedUploadId: 'u-ann',
          mode: 'both',
          maskCoverage: 0.15,
          bboxes: [{ x: 0.1, y: 0.2, w: 0.5, h: 0.25, note: '左手' }],
        }],
      },
      { workbench: wb, assets },
    )
    assert.equal(okRes.ok, true)
    const rePart = okRes.parts.find((p): p is RegionEditPart => p.type === 'region_edit')
    assert.ok(rePart)
    assert.equal(rePart.width, 200)
    assert.equal(rePart.height, 400)
    assert.equal(rePart.assetId, VALID_UUID)
    assert.equal(rePart.maskPath, maskImg)

    // 5. sanitizeHistoryMedia redacts region_edit if ANY of basePath/maskPath/annotatedPath is unauthorized
    const msg: MessageDto = { id: 'm1', conversationId: 'c1', role: 'user', createdAt: '2026-01-01T00:00:00Z', parts: [rePart] }
    const redacted = sanitizeHistoryMedia([msg], p => p !== maskImg)
    assert.equal(redacted[0]?.parts[0]?.type, 'text')

    // 6. turn-media-prep pre-scales annotatedPath (not maskPath), adapters inject formatted prompt + image, tool-loader mounts asset_inspect, compactor counts weight
    const inlineMap = await prepareHistoryInlineImages([msg], new Set())
    assert.equal(inlineMap.has(annImg), true)
    assert.equal(inlineMap.has(maskImg), false)

    const ds = buildDeepSeekMessages('sys', [msg], { inlineImageMap: inlineMap })
    assert.equal(Array.isArray(ds[1]?.content), true)
    const dsParts = ds[1]!.content as Array<{ type: string; text?: string }>
    assert.match(dsParts[0]?.text ?? '', /局部重绘编辑区/)
    assert.match(dsParts[0]?.text ?? '', /px=\(20,80,100×100\)/)
    assert.equal(dsParts.some(p => p.type === 'image_url'), true)

    const gm = buildGeminiContents([msg], undefined, undefined, inlineMap)
    assert.equal(gm[0]?.parts?.some(p => 'inlineData' in p), true)

    assert.equal(detectRequiredGroupsFromHistory([msg]).includes('asset_inspect'), true)

    const watermark = computeNextCompactWatermark(
      [
        { ...msg, seq: 1 },
        { ...msg, id: 'm2', seq: 2 },
        { ...msg, id: 'm3', seq: 3 },
        { id: 'a1', conversationId: 'c1', role: 'assistant', createdAt: '2026-01-01T00:00:01Z', parts: [{ type: 'text', text: 'ok' }], seq: 4 },
        { id: 'u2', conversationId: 'c1', role: 'user', createdAt: '2026-01-01T00:00:02Z', parts: [{ type: 'text', text: 't2' }], seq: 5 },
        { id: 'a2', conversationId: 'c1', role: 'assistant', createdAt: '2026-01-01T00:00:02Z', parts: [{ type: 'text', text: 'ok2' }], seq: 6 },
        { id: 'u3', conversationId: 'c1', role: 'user', createdAt: '2026-01-01T00:00:03Z', parts: [{ type: 'text', text: 't3' }], seq: 7 },
      ],
      0,
    )
    assert.equal(watermark, 4)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
