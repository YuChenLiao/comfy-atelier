import { expect, test, type Locator, type Page } from '@playwright/test'
import { startAtelierHarness, type AtelierE2EHarness } from './helpers/atelier-harness.js'

let harness: AtelierE2EHarness
let pageErrors: Error[] = []

function composerInput(page: Page): Locator {
  return page.locator('textarea[aria-autocomplete="list"]')
}

async function openFreshConversation(page: Page): Promise<void> {
  await page.goto(harness.baseUrl)
  await expect(page.getByText('Comfy Atelier', { exact: true })).toBeVisible()
  const newBtn = page.getByRole('button', { name: '新建画室对话' })
  await expect(newBtn).toBeVisible()
  await Promise.all([
    page.waitForResponse(
      r => r.url().endsWith('/api/conversations') && r.request().method() === 'POST' && r.ok(),
    ),
    newBtn.click(),
  ])
  await expect(composerInput(page)).toBeVisible()
  await expect(page.locator('main img[src*="/api/media"]')).toHaveCount(0)
}

async function sendPrompt(page: Page, text: string): Promise<void> {
  const input = composerInput(page)
  await input.fill(text)
  await input.press('Enter')
}

async function expectImageLoaded(img: Locator, expectedSize?: number): Promise<void> {
  await expect(img).toBeVisible()
  await expect.poll(async () => {
    return img.evaluate(el => {
      const node = el as HTMLImageElement
      if (!node.complete || node.naturalWidth === 0) return { w: 0, h: 0 }
      return { w: node.naturalWidth, h: node.naturalHeight }
    })
  }).toEqual(
    expectedSize !== undefined
      ? { w: expectedSize, h: expectedSize }
      : expect.objectContaining({ w: expect.any(Number), h: expect.any(Number) }),
  )
  if (expectedSize === undefined) {
    const dims = await img.evaluate(el => {
      const node = el as HTMLImageElement
      return { w: node.naturalWidth, h: node.naturalHeight }
    })
    expect(dims.w).toBeGreaterThan(0)
    expect(dims.h).toBeGreaterThan(0)
  }
}

test.describe.serial('Comfy Atelier Core User Journeys', () => {
  test.beforeAll(async () => {
    harness = await startAtelierHarness()
  })

  test.afterAll(async () => {
    if (harness) {
      await harness.close()
    }
  })

  test.beforeEach(({ page }) => {
    harness.mockLlm.reset()
    harness.mockComfy.reset()
    pageErrors = []
    page.on('pageerror', err => {
      pageErrors.push(err)
    })
  })

  test.afterEach(async ({}, testInfo) => {
    if (testInfo.status !== testInfo.expectedStatus && harness) {
      await testInfo.attach('server-logs.txt', {
        body: harness.getServerLogs() || '(empty)',
        contentType: 'text/plain',
      })
      return
    }
    expect(pageErrors, `Unexpected uncaught page errors: ${pageErrors.map(e => e.message).join('; ')}`).toEqual([])
    expect(harness.mockLlm.unexpectedCalls).toBe(0)
    expect(harness.mockLlm.pendingCount).toBe(0)
  })

  test('Journey 1: new conversation -> streaming reply -> run card -> reload persistence', async ({ page }) => {
    harness.mockLlm.enqueueToolCall('comfyui_run', {
      workflow: { id: 'e2e-txt2img' },
      vars: { prompt: 'sunset mountain landscape', seed: 1001 },
      wait: true,
    })
    harness.mockLlm.enqueueText('已为你生成日落山景图，点击成图可查看大图与参数。')

    await openFreshConversation(page)
    await sendPrompt(page, '帮我画一张日落山景图')

    await expect(page.getByText('已为你生成日落山景图，点击成图可查看大图与参数。')).toBeVisible()
    expect(harness.mockComfy.promptCalls.length).toBe(1)
    const promptPayload = JSON.stringify(harness.mockComfy.promptCalls[0]!.body)
    expect(promptPayload).toContain('sunset mountain landscape')
    expect(promptPayload).toContain('1001')

    const runImg = page.locator('main img[src*="/api/media"]').first()
    await expectImageLoaded(runImg, 128)
    const beforeReloadSrc = await runImg.getAttribute('src')
    expect(beforeReloadSrc).toBeTruthy()

    // Reload page and verify persisted conversation, user prompt, assistant reply, and same run card image
    await page.reload()
    await expect(page.getByRole('button', { name: '帮我画一张日落山景图' })).toBeVisible()
    await expect(page.locator('main').getByText('帮我画一张日落山景图')).toBeVisible()
    await expect(page.getByText('已为你生成日落山景图，点击成图可查看大图与参数。')).toBeVisible()
    const reloadedImg = page.locator('main img[src*="/api/media"]').first()
    await expectImageLoaded(reloadedImg, 128)
    await expect(reloadedImg).toHaveAttribute('src', beforeReloadSrc!)
  })

  test('Journey 2: batch run -> X/Y matrix grid picker -> A/B compare modal', async ({ page }) => {
    harness.mockLlm.enqueueToolCall('comfyui_run_batch', {
      workflow: { id: 'e2e-txt2img' },
      vars: { prompt: 'cyberpunk rainy street' },
      grid: { cfg: [5, 7], seed: [101, 202] },
      wait: true,
    })
    harness.mockLlm.enqueueText('已完成 2×2 批量对比出图，你可以勾选两张进入双图对比。')

    await openFreshConversation(page)
    await sendPrompt(page, '做一组 cfg 和 seed 的 2x2 批量对比')

    // comfyui_run_batch triggers default expensive_only approval gate
    const approvalCard = page.getByRole('region', { name: '操作审批：comfyui_run_batch' })
    await expect(approvalCard).toBeVisible()
    await approvalCard.getByRole('button', { name: '批准执行' }).click()
    await expect(approvalCard).toBeHidden()

    await expect(page.getByText('已完成 2×2 批量对比出图，你可以勾选两张进入双图对比。')).toBeVisible()
    await expect(page.getByText('X/Y 矩阵 · cfg × seed')).toBeVisible()
    await expect(page.getByText('已完成 4/4')).toBeVisible()
    expect(harness.mockComfy.promptCalls.length).toBe(4)

    // Verify all 4 (cfg, seed) grid combinations were submitted to ComfyUI
    const submittedCombos = new Set(
      harness.mockComfy.promptCalls.map(call => {
        const promptGraph = (call.body.prompt ?? {}) as Record<string, { inputs?: { cfg?: number; seed?: number } }>
        const sampler = promptGraph['5']?.inputs
        return `${sampler?.cfg}:${sampler?.seed}`
      }),
    )
    expect(submittedCombos).toEqual(new Set(['5:101', '5:202', '7:101', '7:202']))

    // Verify all 4 matrix cell images loaded at 128x128
    for (let idx = 1; idx <= 4; idx += 1) {
      await expectImageLoaded(page.locator(`main img[alt="#${idx}"]`), 128)
    }

    // Pick two cells and open A/B compare modal
    await page.getByRole('checkbox', { name: '选择第 1 项' }).click()
    await page.getByRole('checkbox', { name: '选择第 2 项' }).click()

    await expect(page.getByText('已选 2 张')).toBeVisible()
    await page.getByRole('button', { name: '双图对比' }).click()

    const compareDialog = page.getByRole('dialog', { name: '双图并排对比' })
    await expect(compareDialog).toBeVisible()
    await expect(compareDialog.getByText('#1 vs #2')).toBeVisible()
    await expectImageLoaded(compareDialog.getByAltText('左图 #1'), 128)
    await expectImageLoaded(compareDialog.getByAltText('右图 #2'), 128)
    await expect(compareDialog.getByText('101')).toBeVisible()
    await expect(compareDialog.getByText('202')).toBeVisible()

    // Switch to A/B split curtain mode and verify both images load
    const splitBtn = compareDialog.getByRole('button', { name: 'A/B 卷帘' })
    await splitBtn.click()
    await expect(splitBtn).toHaveAttribute('aria-pressed', 'true')
    const splitImgs = compareDialog.locator('img')
    await expect(splitImgs).toHaveCount(2)
    await expectImageLoaded(splitImgs.nth(0), 128)
    await expectImageLoaded(splitImgs.nth(1), 128)

    await compareDialog.getByRole('button', { name: '关闭对比' }).click()
    await expect(compareDialog).toBeHidden()
  })

  test('Journey 3: Lightbox -> MaskEditor region edit -> Composer submission', async ({ page }) => {
    harness.mockLlm.enqueueToolCall('comfyui_run', {
      workflow: { id: 'e2e-txt2img' },
      vars: { prompt: 'anime girl under blue sky', seed: 2026 },
      wait: true,
    })
    harness.mockLlm.enqueueText('底图已生成，点击图片可以进入局部重绘。')

    await openFreshConversation(page)
    await sendPrompt(page, '先生成一张蓝天下的少女底图')

    await expect(page.getByText('底图已生成，点击图片可以进入局部重绘。')).toBeVisible()
    const runImg = page.locator('main img[src*="/api/media"]').first()
    await expectImageLoaded(runImg, 128)

    // Open Lightbox and enter MaskEditor
    await runImg.click()
    const lightbox = page.getByRole('dialog', { name: '作品详情预览' })
    await expect(lightbox).toBeVisible()
    await lightbox.getByRole('button', { name: '局部重绘 / 标注重绘区' }).click()

    const editorDialog = page.getByRole('dialog', { name: '局部重绘与区域标注' })
    await expect(editorDialog).toBeVisible()

    const maskImg = editorDialog.locator('img[alt="局部重绘底图"]')
    await expectImageLoaded(maskImg, 128)

    const canvas = editorDialog.locator('canvas[aria-label="局部重绘蒙版画布"]')
    await expect(canvas).toBeVisible()
    const box = await canvas.boundingBox()
    expect(box).not.toBeNull()

    // Paint a brush stroke across the canvas center
    await page.mouse.move(box!.x + box!.width * 0.25, box!.y + box!.height * 0.35)
    await page.mouse.down()
    await page.mouse.move(box!.x + box!.width * 0.75, box!.y + box!.height * 0.65, { steps: 6 })
    await page.mouse.up()

    await expect(editorDialog.getByText(/蒙版覆盖/)).toBeVisible()

    // Fill overall edit instruction and confirm to attach into Composer
    await editorDialog.getByLabel(/整体修改说明/).fill('把涂抹区域的天空改成极光夜景')
    await editorDialog.getByRole('button', { name: '确认并加入对话' }).click()

    await expect(editorDialog).toBeHidden()
    await expect(composerInput(page)).toHaveValue('把涂抹区域的天空改成极光夜景')
    await expect(page.getByRole('button', { name: '移除局部重绘' })).toBeVisible()
    await expectImageLoaded(page.getByAltText('局部重绘预览'))

    // Submit the region edit turn and verify the last user message sent to LLM includes region metadata & annotated image
    const prevReqCount = harness.mockLlm.requests.length
    harness.mockLlm.enqueueText('已收到你的局部重绘蒙版与说明，正在按极光夜景方案调整。')
    await composerInput(page).press('Enter')

    await expect(page.getByText('已收到你的局部重绘蒙版与说明，正在按极光夜景方案调整。')).toBeVisible()
    expect(harness.mockLlm.requests.length).toBe(prevReqCount + 1)

    const lastReq = harness.mockLlm.requests[harness.mockLlm.requests.length - 1]!
    const userMessages = (lastReq.body.messages ?? []).filter(m => m.role === 'user')
    const lastUser = userMessages[userMessages.length - 1]
    expect(lastUser).toBeDefined()
    expect(Array.isArray(lastUser!.content)).toBe(true)

    const parts = lastUser!.content as Array<{ type: string; text?: string; image_url?: { url?: string } }>
    const textPart = parts.find(p => p.type === 'text')?.text ?? ''
    expect(textPart).toContain('把涂抹区域的天空改成极光夜景')
    expect(textPart).toContain('[局部重绘编辑区')
    expect(textPart).toContain('底图路径=')
    expect(textPart).toContain('蒙版路径(白色=重绘区域,黑色=保留区域)=')

    const imagePart = parts.find(p => p.type === 'image_url')
    expect(imagePart?.image_url?.url).toMatch(/^data:image\/(webp|png|jpeg);base64,/)
  })

  test('Journey 4: Approval gate (reject + session allow) and mid-turn steering queue', async ({ page }) => {
    await openFreshConversation(page)

    // Part A: Reject an expensive batch tool call and verify rejection reason reaches LLM
    harness.mockLlm.enqueueToolCall('comfyui_run_batch', {
      workflow: { id: 'e2e-txt2img' },
      vars: { prompt: 'expensive batch reject test' },
      grid: { seed: [401, 402] },
      wait: true,
    })
    harness.mockLlm.enqueueText('好的，已按你的要求取消本次批量出图。')

    await sendPrompt(page, '帮我批量生成两张测试图')
    const rejectCard = page.getByRole('region', { name: '操作审批：comfyui_run_batch' })
    await expect(rejectCard).toBeVisible()
    await rejectCard.getByLabel('拒绝原因').fill('预算超限先取消')
    await rejectCard.getByRole('button', { name: '拒绝' }).click()
    await expect(rejectCard).toBeHidden()

    await expect(page.getByText('好的，已按你的要求取消本次批量出图。')).toBeVisible()
    expect(harness.mockComfy.promptCalls.length).toBe(0)
    const rejectFollowupMsgs = harness.mockLlm.requests[harness.mockLlm.requests.length - 1]!.body.messages ?? []
    const rejectToolMsg = rejectFollowupMsgs.find(m => m.role === 'tool')
    expect(JSON.stringify(rejectToolMsg?.content ?? '')).toContain('user_rejected')
    expect(JSON.stringify(rejectToolMsg?.content ?? '')).toContain('预算超限先取消')

    // Part B: Approve with "本会话始终允许" and verify subsequent batch skips approval
    harness.mockLlm.enqueueToolCall('comfyui_run_batch', {
      workflow: { id: 'e2e-txt2img' },
      vars: { prompt: 'session allow first batch' },
      grid: { seed: [501, 502] },
      wait: true,
    })
    harness.mockLlm.enqueueText('第一次批量出图已完成并记住会话放行。')

    await sendPrompt(page, '那现在开始第一轮批量')
    const allowCard = page.getByRole('region', { name: '操作审批：comfyui_run_batch' })
    await expect(allowCard).toBeVisible()
    await allowCard.getByRole('button', { name: '本会话始终允许' }).click()
    await expect(allowCard).toBeHidden()

    await expect(page.getByText('第一次批量出图已完成并记住会话放行。')).toBeVisible()
    expect(harness.mockComfy.promptCalls.length).toBe(2)

    // Second batch in same conversation should NOT show approval card
    harness.mockLlm.enqueueToolCall('comfyui_run_batch', {
      workflow: { id: 'e2e-txt2img' },
      vars: { prompt: 'session allow second batch' },
      grid: { seed: [601, 602] },
      wait: true,
    })
    harness.mockLlm.enqueueText('第二次批量出图已免审批直接完成。')

    await sendPrompt(page, '再来一轮同样参数的批量')
    await expect(page.getByText('第二次批量出图已免审批直接完成。')).toBeVisible()
    await expect(page.getByRole('region', { name: '操作审批：comfyui_run_batch' })).toHaveCount(0)
    expect(harness.mockComfy.promptCalls.length).toBe(4)

    // Part C: Mid-turn Steering Queue (queue follow-up during active SSE stream, auto-dispatch on finish)
    const beforePartC = harness.mockLlm.requests.length
    const gate = harness.mockLlm.enqueueGatedText('正在构思初始构图方案…', '初始方案已整理完毕。')
    harness.mockLlm.enqueueText('已收到你的排队插话，切换为夜景霓虹灯光方案。')

    await sendPrompt(page, '帮我构思一套日间森林构图')
    await gate.started
    await expect(page.getByText('正在构思初始构图方案…')).toBeVisible()

    // Type follow-up while first turn is still streaming -> enters QueuedFollowupTray
    await sendPrompt(page, '请改成夜景霓虹灯光')
    const queueTray = page.getByRole('region', { name: '待发送队列' })
    await expect(queueTray).toBeVisible()
    await expect(queueTray.getByText('待发送队列 (1/5)')).toBeVisible()
    await expect(queueTray.getByText('请改成夜景霓虹灯光')).toBeVisible()

    // Release turn 1 -> turn 1 completes and queued follow-up automatically dispatches as a second turn
    gate.release()
    await expect(page.getByText('初始方案已整理完毕。')).toBeVisible()
    await expect(page.getByText('已收到你的排队插话，切换为夜景霓虹灯光方案。')).toBeVisible()
    await expect(queueTray).toBeHidden()

    expect(harness.mockLlm.requests.length).toBe(beforePartC + 2)
    const steeringMsgs = harness.mockLlm.requests[harness.mockLlm.requests.length - 1]!.body.messages ?? []
    const lastSteeringUser = steeringMsgs[steeringMsgs.length - 1]
    const prevAssistant = steeringMsgs[steeringMsgs.length - 2]
    expect(lastSteeringUser?.role).toBe('user')
    expect(JSON.stringify(lastSteeringUser?.content ?? '')).toContain('请改成夜景霓虹灯光')
    expect(prevAssistant?.role).toBe('assistant')
    expect(JSON.stringify(prevAssistant?.content ?? '')).toContain('正在构思初始构图方案…初始方案已整理完毕。')
  })
})
