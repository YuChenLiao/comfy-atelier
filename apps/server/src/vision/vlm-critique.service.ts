import fs from 'node:fs'
import { GoogleGenAI } from '@google/genai'
import { BadRequestException, ForbiddenException, Inject, Injectable, Logger, Optional } from '@nestjs/common'
import type {
  ImageCritiqueResult,
  LlmProviderId,
  VlmCritiqueReport,
} from '@atelier/shared'
import { AssetsService } from '../assets/assets.service.js'
import { SettingsService } from '../settings/settings.service.js'
import { detectImageType } from '../workbench/image-upload.js'
import { WorkbenchService } from '../workbench/workbench.service.js'
import { prepareVisionImageFromFile } from './image-preprocessor.js'
import type { PreparedVisionImage } from './image-preprocessor.js'
import { analyzeImageProgrammatically } from './programmatic-analyzer.js'
import {
  buildCritiquePrompt,
  combineSignal,
  extractNumericVar,
  normalizeGeminiBaseUrl,
  parseVlmJson,
  readFileHeadBytes,
} from './vlm-critique-helpers.js'

export interface CritiqueImageInput {
  assetId?: string
  promptId?: string
  uploadId?: string
  artifactIndex?: number
  expectedPrompt?: string
  forceVlm?: boolean
  preferredProvider?: LlmProviderId
  preferredModel?: string
  signal?: AbortSignal
}

export type OverrideVlmCaller = (input: {
  image: PreparedVisionImage
  promptText: string
  provider: LlmProviderId
  model: string
}) => Promise<{ report: VlmCritiqueReport; provider: LlmProviderId; model: string }>

class VisionUnsupportedHttpError extends Error {
  constructor(status: number, body: string) {
    super(`HTTP ${status}: ${body.slice(0, 240)}`)
    this.name = 'VisionUnsupportedHttpError'
  }
}

@Injectable()
export class VlmCritiqueService {
  private readonly logger = new Logger(VlmCritiqueService.name)
  private overrideCaller: OverrideVlmCaller | null = null

  constructor(
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(WorkbenchService) private readonly workbench: WorkbenchService,
    @Optional() @Inject(AssetsService) private readonly assets?: AssetsService,
  ) {}

  setOverrideVlmCaller(caller: OverrideVlmCaller | null): void {
    this.overrideCaller = caller
  }

  private async resolveTarget(input: CritiqueImageInput): Promise<{
    filePath: string
    assetId?: string
    promptId?: string
    uploadId?: string
    workflowId?: string
    expectedPrompt?: string
    expectedWidth?: number
    expectedHeight?: number
  }> {
    if (input.assetId?.trim()) {
      if (!this.assets) throw new BadRequestException('资产服务未就绪')
      const asset = await this.assets.getById(input.assetId.trim())
      if (asset.trashedAt) throw new BadRequestException('引用的资产已移入回收站，拒绝审图')
      if (asset.kind !== 'image') throw new BadRequestException('仅支持对图像资产进行视觉审图')
      if (!this.workbench.isAuthorizedPath(asset.filePath)) {
        throw new ForbiddenException('拒绝读取未授权路径内的图像')
      }
      return {
        filePath: asset.filePath,
        assetId: asset.id,
        ...(asset.promptId ? { promptId: asset.promptId } : {}),
        ...(asset.workflowId ? { workflowId: asset.workflowId } : {}),
        expectedPrompt: input.expectedPrompt?.trim() || asset.positivePrompt || undefined,
        expectedWidth: extractNumericVar(asset.vars ?? {}, ['width', 'w']),
        expectedHeight: extractNumericVar(asset.vars ?? {}, ['height', 'h']),
      }
    }

    if (input.promptId?.trim()) {
      const pid = input.promptId.trim()
      const idx = Math.max(0, Math.floor(input.artifactIndex ?? 0))
      let allAssetsForPrompt: Awaited<ReturnType<AssetsService['listAllByPromptId']>> = []
      if (this.assets) {
        allAssetsForPrompt = typeof this.assets.listAllByPromptId === 'function'
          ? await this.assets.listAllByPromptId(pid)
          : await this.assets.listByPromptId(pid)
        const picked = allAssetsForPrompt[idx] ?? allAssetsForPrompt[0]
        if (picked) {
          if (picked.trashedAt) throw new BadRequestException('引用的资产已移入回收站，拒绝审图')
          if (picked.kind !== 'image') throw new BadRequestException('仅支持对图像资产进行视觉审图')
          if (!this.workbench.isAuthorizedPath(picked.filePath)) {
            throw new ForbiddenException('拒绝读取未授权路径内的图像')
          }
          return {
            filePath: picked.filePath,
            assetId: picked.id,
            promptId: pid,
            ...(picked.workflowId ? { workflowId: picked.workflowId } : {}),
            expectedPrompt: input.expectedPrompt?.trim() || picked.positivePrompt || undefined,
            expectedWidth: extractNumericVar(picked.vars ?? {}, ['width', 'w']),
            expectedHeight: extractNumericVar(picked.vars ?? {}, ['height', 'h']),
          }
        }
      }
      const runStatus = await this.workbench.getRunStatus(pid)
      const artifact = runStatus?.artifacts?.[idx] ?? runStatus?.artifacts?.[0]
      if (!artifact?.path) {
        throw new BadRequestException(`任务 ${pid} 尚未产出可审图的图像产物`)
      }
      const matchedAsset = allAssetsForPrompt.find(a => a.filePath === artifact.path)
      if (matchedAsset?.trashedAt) {
        throw new BadRequestException('引用的资产已移入回收站，拒绝审图')
      }
      if (matchedAsset && matchedAsset.kind !== 'image') {
        throw new BadRequestException('仅支持对图像资产进行视觉审图')
      }
      if (!this.workbench.isAuthorizedPath(artifact.path) || !fs.existsSync(artifact.path)) {
        throw new ForbiddenException('拒绝读取未授权或不存在的任务产物路径')
      }
      const head = readFileHeadBytes(artifact.path, 64)
      if (!head || !detectImageType(head)) {
        throw new BadRequestException('该任务产物不是受支持的图像文件')
      }
      const vars = (runStatus?.vars ?? {}) as Record<string, unknown>
      const promptFromVars = typeof vars.prompt === 'string'
        ? vars.prompt
        : typeof vars.positive === 'string'
          ? vars.positive
          : undefined
      return {
        filePath: artifact.path,
        promptId: pid,
        ...(runStatus?.workflowId ? { workflowId: runStatus.workflowId } : {}),
        expectedPrompt: input.expectedPrompt?.trim() || promptFromVars,
        expectedWidth: extractNumericVar(vars, ['width', 'w']),
        expectedHeight: extractNumericVar(vars, ['height', 'h']),
      }
    }

    if (input.uploadId?.trim()) {
      const resolved = this.workbench.resolveUpload(input.uploadId.trim())
      if (!resolved) throw new BadRequestException(`找不到上传附件：${input.uploadId}`)
      if (!resolved.mime.startsWith('image/')) {
        throw new BadRequestException('仅支持对图片附件进行视觉审图')
      }
      if (!this.workbench.isAuthorizedPath(resolved.path)) {
        throw new ForbiddenException('拒绝读取未授权路径内的附件')
      }
      return {
        filePath: resolved.path,
        uploadId: input.uploadId.trim(),
        ...(input.expectedPrompt?.trim() ? { expectedPrompt: input.expectedPrompt.trim() } : {}),
      }
    }

    throw new BadRequestException('请提供 assetId、promptId 或 uploadId 之一')
  }

  private async callOpenAiCompatVlm(opts: {
    apiKey: string
    baseUrl: string
    model: string
    promptText: string
    image: PreparedVisionImage
    signal?: AbortSignal
  }): Promise<VlmCritiqueReport> {
    const base = opts.baseUrl.replace(/\/+$/, '')
    const isReasoner = /reasoner/i.test(opts.model)
    const body: Record<string, unknown> = {
      model: opts.model,
      stream: false,
      max_tokens: 900,
      ...(!isReasoner ? { temperature: 0.25 } : {}),
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: opts.promptText },
            { type: 'image_url', image_url: { url: `data:${opts.image.mimeType};base64,${opts.image.data}` } },
          ],
        },
      ],
    }

    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${opts.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: combineSignal(opts.signal, 30_000),
    })

    if (!res.ok) {
      const errText = await res.text().catch(() => '')
      if (res.status === 400 || res.status === 422) {
        throw new VisionUnsupportedHttpError(res.status, errText)
      }
      throw new Error(`OpenAI 兼容视觉接口失败 (HTTP ${res.status}): ${errText.slice(0, 240)}`)
    }
    const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> }
    const content = json.choices?.[0]?.message?.content ?? ''
    if (!content.trim()) throw new Error('视觉模型返回空内容')
    return parseVlmJson(content)
  }

  private async callGeminiVlm(opts: {
    apiKey: string
    baseUrl?: string
    model: string
    promptText: string
    image: PreparedVisionImage
    signal?: AbortSignal
  }): Promise<VlmCritiqueReport> {
    const customBase = normalizeGeminiBaseUrl(opts.baseUrl)
    const ai = new GoogleGenAI({
      apiKey: opts.apiKey,
      ...(customBase ? { httpOptions: { baseUrl: customBase } } : {}),
    })
    const res = await ai.models.generateContent({
      model: opts.model,
      contents: [
        {
          role: 'user',
          parts: [
            { text: opts.promptText },
            { inlineData: { mimeType: opts.image.mimeType, data: opts.image.data } },
          ],
        },
      ],
      config: {
        temperature: 0.25,
        responseMimeType: 'application/json',
        abortSignal: combineSignal(opts.signal, 30_000),
      },
    })
    const text = res.text ?? ''
    if (!text.trim()) throw new Error('Gemini 视觉接口返回空内容')
    return parseVlmJson(text)
  }

  async critiqueImage(input: CritiqueImageInput): Promise<ImageCritiqueResult> {
    const started = Date.now()
    const target = await this.resolveTarget(input)

    // Stage 1: deterministic programmatic analysis via sharp (~10ms, 0 LLM tokens)
    const programmatic = await analyzeImageProgrammatically({
      filePath: target.filePath,
      expectedWidth: target.expectedWidth,
      expectedHeight: target.expectedHeight,
    })

    if (programmatic.verdict === 'fail' && !input.forceVlm) {
      return {
        ok: true,
        ...(target.assetId ? { assetId: target.assetId } : {}),
        ...(target.promptId ? { promptId: target.promptId } : {}),
        ...(target.uploadId ? { uploadId: target.uploadId } : {}),
        ...(target.workflowId ? { workflowId: target.workflowId } : {}),
        programmatic,
        shortCircuited: true,
        tookMs: Date.now() - started,
      }
    }

    // Stage 2: pre-scale <= 1024px WebP & call VLM
    const prepared = await prepareVisionImageFromFile(target.filePath)
    if (!prepared) {
      return {
        ok: true,
        ...(target.assetId ? { assetId: target.assetId } : {}),
        ...(target.promptId ? { promptId: target.promptId } : {}),
        ...(target.uploadId ? { uploadId: target.uploadId } : {}),
        ...(target.workflowId ? { workflowId: target.workflowId } : {}),
        programmatic,
        shortCircuited: false,
        degradedReason: '图像预缩放失败，仅返回程序分析结果',
        tookMs: Date.now() - started,
      }
    }

    const promptText = buildCritiquePrompt(target.expectedPrompt, target.workflowId, programmatic)
    const cfg = await this.settings.resolve()
    const prefProvider: LlmProviderId = input.preferredProvider ?? cfg.defaultProvider
    const prefModel = input.preferredModel?.trim() || cfg.defaultModel

    if (this.overrideCaller) {
      try {
        const res = await this.overrideCaller({
          image: prepared,
          promptText,
          provider: prefProvider,
          model: prefModel,
        })
        return {
          ok: true,
          ...(target.assetId ? { assetId: target.assetId } : {}),
          ...(target.promptId ? { promptId: target.promptId } : {}),
          ...(target.uploadId ? { uploadId: target.uploadId } : {}),
          ...(target.workflowId ? { workflowId: target.workflowId } : {}),
          programmatic,
          vlm: res.report,
          shortCircuited: false,
          vlmProvider: res.provider,
          vlmModel: res.model,
          tookMs: Date.now() - started,
        }
      } catch (err) {
        return {
          ok: true,
          ...(target.assetId ? { assetId: target.assetId } : {}),
          ...(target.promptId ? { promptId: target.promptId } : {}),
          ...(target.uploadId ? { uploadId: target.uploadId } : {}),
          ...(target.workflowId ? { workflowId: target.workflowId } : {}),
          programmatic,
          shortCircuited: false,
          degradedReason: err instanceof Error ? err.message : String(err),
          tookMs: Date.now() - started,
        }
      }
    }

    let vlm: VlmCritiqueReport | undefined
    let vlmProvider: LlmProviderId | undefined
    let vlmModel: string | undefined
    let degradedReason: string | undefined

    const tryGemini = async (modelId: string): Promise<boolean> => {
      if (!cfg.geminiApiKey) return false
      try {
        vlm = await this.callGeminiVlm({
          apiKey: cfg.geminiApiKey,
          baseUrl: cfg.geminiBaseUrl,
          model: modelId,
          promptText,
          image: prepared,
          signal: input.signal,
        })
        vlmProvider = 'gemini'
        vlmModel = modelId
        return true
      } catch (err) {
        degradedReason = err instanceof Error ? err.message : String(err)
        return false
      }
    }

    const tryOpenAiCompat = async (modelId: string): Promise<'ok' | 'unsupported' | 'failed'> => {
      if (!cfg.deepseekApiKey) return 'failed'
      try {
        vlm = await this.callOpenAiCompatVlm({
          apiKey: cfg.deepseekApiKey,
          baseUrl: cfg.deepseekBaseUrl,
          model: modelId,
          promptText,
          image: prepared,
          signal: input.signal,
        })
        vlmProvider = 'deepseek'
        vlmModel = modelId
        return 'ok'
      } catch (err) {
        degradedReason = err instanceof Error ? err.message : String(err)
        return err instanceof VisionUnsupportedHttpError ? 'unsupported' : 'failed'
      }
    }

    if (prefProvider === 'gemini') {
      const ok = await tryGemini(prefModel || 'gemini-2.5-flash')
      if (!ok && cfg.deepseekApiKey) {
        const fallbackModel = cfg.defaultProvider === 'deepseek' && cfg.defaultModel
          ? cfg.defaultModel
          : 'deepseek-chat'
        const status = await tryOpenAiCompat(fallbackModel)
        if (status === 'ok') degradedReason = undefined
      }
    } else {
      const status = await tryOpenAiCompat(prefModel || 'deepseek-chat')
      if (status !== 'ok' && cfg.geminiApiKey) {
        this.logger.debug(`OpenAI 兼容模型不支持或视觉调用失败 (${degradedReason ?? status})，自动回退 Gemini 审图`)
        const fallbackModel = cfg.defaultProvider === 'gemini' && cfg.defaultModel
          ? cfg.defaultModel
          : 'gemini-2.5-flash'
        const ok = await tryGemini(fallbackModel)
        if (ok) degradedReason = undefined
      }
    }

    if (!vlm && !degradedReason) {
      degradedReason = '未配置支持视觉审图的模型 API Key，仅返回程序预检结果'
    }

    return {
      ok: true,
      ...(target.assetId ? { assetId: target.assetId } : {}),
      ...(target.promptId ? { promptId: target.promptId } : {}),
      ...(target.uploadId ? { uploadId: target.uploadId } : {}),
      ...(target.workflowId ? { workflowId: target.workflowId } : {}),
      programmatic,
      ...(vlm ? { vlm, vlmProvider, vlmModel } : {}),
      shortCircuited: false,
      ...(degradedReason ? { degradedReason } : {}),
      tookMs: Date.now() - started,
    }
  }
}
