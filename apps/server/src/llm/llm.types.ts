import type {
  AssetRefPart,
  ImageRefPart,
  LlmProviderId,
  LlmSamplingParams,
  LlmThinkingLevel,
  MaterialRefPart,
  MessageDto,
  ModelInfo,
  RegionEditPart,
  SkillInvokePart,
} from '@atelier/shared'

export interface LlmToolDef {
  name: string
  description: string
  parameters: Record<string, unknown>
}

export type LlmStreamChunk =
  | { type: 'reasoning_delta'; delta: string }
  | { type: 'text_delta'; delta: string }
  | {
      type: 'tool_call'
      callId: string
      name: string
      args: Record<string, unknown>
      thoughtSignature?: string
      /** Set when upstream emitted malformed or non-object JSON arguments. */
      parseError?: string
      rawArguments?: string
    }
  | {
      type: 'reasoning_signature'
      thoughtSignature: string
    }
  | {
      type: 'usage'
      promptTokens?: number
      completionTokens?: number
      totalTokens?: number
      cachedTokens?: number
    }

export interface LlmTurnInput {
  model: string
  systemPrompt: string
  history: MessageDto[]
  tools: LlmToolDef[]
  signal: AbortSignal
  apiKey: string
  baseUrl?: string
  /** Ephemeral in-memory base64 images for authorized personal MaterialRefParts (key: `${ref}#${slot ?? ''}`). */
  resolvedMaterialImages?: ReadonlyMap<string, { mimeType: string; data: string }>
  /** Pre-scaled <=1024px WebP base64 images for non-compacted authorized file paths (key: filePath). */
  inlineImageMap?: ReadonlyMap<string, { mimeType: string; data: string }>
  /** Message IDs at or below the compaction watermark whose inline base64 images must be omitted. */
  compactedMessageIds?: ReadonlySet<string>
  /** Optional per-step sampling overrides (omitted for reasoning-only models or provider_default). */
  sampling?: LlmSamplingParams
  /** Optional model thinking effort override ('auto' omits override). */
  thinkingLevel?: LlmThinkingLevel
}

export function formatNoticeText(text: string, opts?: { remainingRetries?: number }): string {
  const retries = opts?.remainingRetries ?? 0
  if (retries > 0) {
    return (
      `[后台任务通知]\n${text}\n`
      + `[提示：已开启自动审图微调重试（剩余自动重试次数：${retries}）。`
      + '请先调用 atelier_critique_image 对刚产出的图像进行审图；仅当发现明显崩坏或废图时才可微调参数提交最多 1 次 comfyui_run / comfyui_rerun 重跑，否则直接向用户汇报结果即可]'
    )
  }
  if (text.includes('[自动审图微调已启用')) {
    return `[后台任务通知]\n${text}`
  }
  return `[后台任务通知]\n${text}\n[提示：以上为后台任务自动通知，仅汇报结果与下一步建议，严禁自行提交新任务]`
}

export function formatImageRefPrompt(part: ImageRefPart): string {
  return `[用户参考图本地路径: ${part.path}${part.name ? ` (${part.name})` : ''}]`
}

export function formatAssetRefPrompt(part: AssetRefPart): string {
  const dims = part.width && part.height ? ` | 尺寸=${part.width}x${part.height}` : ''
  const wf = part.workflowId ? ` | 工作流=${part.workflowId}` : ''
  const seed = part.seed ? ` | seed=${part.seed}` : ''
  const summary = part.promptSummary ? ` | 摘要="${part.promptSummary}"` : ''
  return (
    `[引用资产 assetId=${part.assetId} | 文件=${part.name} | 路径=${part.path}${wf}${dims}${seed}${summary}]`
    + `（如需完整正/负提示词与全部参数，请调用 atelier_inspect_asset(assetId="${part.assetId}")）`
  )
}

export function formatMaterialRefPrompt(part: MaterialRefPart): string {
  const role = part.role ? ` | 角色=${part.role}` : ''
  const slot = part.slot ? ` | 槽位=${part.slot}` : ''
  const kind = part.kind === 'collection' ? ' | 类型=组合卡' : ''
  const summary = part.promptSummary ? ` | 摘要="${part.promptSummary}"` : ''
  return (
    `[引用素材 ref=${part.ref} | 名称="${part.name}"${kind}${role}${slot}${summary}]`
    + `（如需完整提示词、设计要点、组合卡成员或将参考图落盘给图槽，请调用 atelier_inspect_material(ref="${part.ref}", kind="${part.kind}"${part.slot ? `, slot="${part.slot}"` : ''})）`
  )
}

export function formatRegionEditPrompt(part: RegionEditPart): string {
  const modeLabel = part.mode === 'inpaint'
    ? '涂抹蒙版重绘'
    : part.mode === 'annotate'
      ? '红框区域批注'
      : '涂抹蒙版 + 红框批注'
  const cov = `${Math.round(part.maskCoverage * 1000) / 10}%`
  const maskClause = part.maskPath
    ? ` | 蒙版路径(白色=重绘区域,黑色=保留区域)=${part.maskPath}`
    : ''
  const assetClause = part.assetId
    ? ` | assetId=${part.assetId}（如需原图完整参数请调 atelier_inspect_asset）`
    : ''
  const header = `[局部重绘编辑区 | 模式=${modeLabel} | 尺寸=${part.width}×${part.height} | 遮罩占比=${cov} | 底图路径=${part.basePath}${maskClause}${assetClause}]`
  if (part.bboxes.length === 0) return header
  const lines = part.bboxes.map((b, idx) => {
    const px = Math.round(b.x * part.width)
    const py = Math.round(b.y * part.height)
    const pw = Math.round(b.w * part.width)
    const ph = Math.round(b.h * part.height)
    const norm = `[${b.x.toFixed(3)}, ${b.y.toFixed(3)}, ${b.w.toFixed(3)}, ${b.h.toFixed(3)}]`
    const pix = `(${px},${py},${pw}×${ph})`
    const note = b.note ? ` 批注="${b.note}"` : ''
    return `  #${idx + 1} 区域 norm=${norm} px=${pix}${note}`
  })
  return `${header}\n${lines.join('\n')}`
}

export function formatSkillInvokePrompt(part: SkillInvokePart): string {
  const safeName = part.name.replace(/["\r\n]+/g, ' ').trim()
  return `<skill_content id="${part.skillId}" name="${safeName}">\n${part.body}\n</skill_content>`
}

export interface LlmAdapter {
  readonly id: LlmProviderId
  streamTurn(input: LlmTurnInput): AsyncGenerator<LlmStreamChunk>
  listModels(apiKey: string, baseUrl?: string): Promise<ModelInfo[]>
  discoverModels(apiKey: string, baseUrl?: string): Promise<{ ok: boolean; models: ModelInfo[]; error?: string }>
}
