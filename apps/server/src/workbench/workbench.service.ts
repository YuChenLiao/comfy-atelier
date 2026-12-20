import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import type { OnModuleDestroy } from '@nestjs/common'
import { eq } from 'drizzle-orm'
import {
  createStandaloneRuntime,
  type StandaloneRuntime,
  type ToolSpec,
} from 'agent-comfyui-workbench-core'
import { cloudProfilesPath, readCloudProfiles } from 'agent-comfyui-workbench-core/foundation'
import {
  createToolDepsFromDriver,
  rerunTool,
  runBatchTool,
  runTool,
} from 'agent-comfyui-workbench-core/tools'
import type { RunArtifact, RunState, RunStatusDto, WorkbenchStatusDto } from '@atelier/shared'
import { DRIZZLE } from '../database/database.module.js'
import type { AtelierDb } from '../database/database.module.js'
import { generationRuns } from '../database/schema.js'
import { SettingsService } from '../settings/settings.service.js'
import { canApplyRunState } from './run-state.js'

export interface RegisteredUpload {
  id: string
  path: string
  name: string
  mime: string
  size: number
}

function isWithinRoot(root: string, target: string): boolean {
  const relative = path.relative(root, target)
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}

@Injectable()
export class WorkbenchService implements OnModuleDestroy {
  private readonly logger = new Logger('WorkbenchService')
  readonly runtime: StandaloneRuntime
  private readonly mediaRoots: string[]
  private readonly uploadsById = new Map<string, RegisteredUpload>()
  private readonly pluginDir?: string

  private readonly tools: ToolSpec[]

  constructor(
    @Inject(DRIZZLE) private readonly db: AtelierDb,
    @Optional() @Inject(SettingsService) private readonly settings?: SettingsService,
  ) {
    const pluginDir = process.env.CWB_PLUGIN_DIR?.trim()
    this.pluginDir = pluginDir || undefined
    const logger = {
      info: (msg: unknown) => this.logger.log(String(msg)),
      warn: (msg: unknown) => this.logger.warn(String(msg)),
      error: (msg: unknown) => this.logger.error(String(msg)),
    }
    this.runtime = createStandaloneRuntime({
      ...(pluginDir ? { pluginDir } : {}),
      logger,
    })

    // Re-bind the 3 generation tools so Atelier owns runWait ('async') and
    // notifyMode (live SettingsService reactiveFollowup) independently of any
    // local ~/.dsh-comfyui-workbench/settings.json toggles, while preserving
    // progressStream/timeouts/workflowSkillGate from runtime.settings.
    const genDeps = createToolDepsFromDriver(this.runtime.driver, {
      workflowsDir: this.runtime.workflowsDir,
      outputDir: this.runtime.outputDir,
      uploadsDir: () => this.runtime.uploadsDir,
      ...(this.runtime.client ? { client: this.runtime.client } : {}),
      index: this.runtime.index,
      runs: this.runtime.runs,
      skillGate: this.runtime.skillGate,
      materialRegistry: this.runtime.materialRegistry,
      logger,
      timeoutMs: this.runtime.settings.timeoutMs,
      pollIntervalMs: this.runtime.settings.pollIntervalMs,
      runWaitMaxMs: this.runtime.settings.runWaitMaxMs,
      progressStream: () => this.runtime.settings.progressStream,
      workflowSkillGate: () => this.runtime.settings.workflowSkillGate,
      runWait: () => 'async',
      notifyMode: () => this.settings?.getReactiveFollowupSync() ?? 'done-only',
    })
    const overridesByName = new Map<string, ToolSpec>([
      ['comfyui_run', runTool(genDeps)],
      ['comfyui_rerun', rerunTool(genDeps)],
      ['comfyui_run_batch', runBatchTool(genDeps)],
    ])
    this.tools = this.runtime.tools.map(t => overridesByName.get(t.name) ?? t)

    this.logger.log(
      `已挂载 @cwb/core（mode=${this.runtime.driver.mode}, tools=${this.tools.length}, workflowsDir=${this.runtime.workflowsDir}）`,
    )
    // Media requests are limited to Atelier's own generated output and upload
    // directories. Core's default asset roots also include process.cwd(), which
    // is far too broad for an HTTP file gateway.
    this.mediaRoots = [this.runtime.outputDir, this.runtime.uploadsDir].map(dir => fs.realpathSync.native(dir))
  }

  getTools(): ToolSpec[] {
    return this.tools
  }

  get uploadsDir(): string {
    return this.runtime.uploadsDir
  }

  get outputDir(): string {
    return this.runtime.outputDir
  }

  isAuthorizedPath(filePath: string): boolean {
    let realPath: string
    try {
      realPath = fs.realpathSync.native(path.resolve(filePath))
    } catch {
      return false
    }
    return this.mediaRoots.some(root => isWithinRoot(root, realPath))
  }

  registerUpload(input: { path: string; name: string; mime: string; size: number }): RegisteredUpload {
    const upload: RegisteredUpload = { id: crypto.randomUUID(), ...input }
    this.uploadsById.set(upload.id, upload)
    // Upload ids are short-lived composer handles. Keep the registry bounded so
    // abandoned composer drafts cannot grow memory without limit.
    if (this.uploadsById.size > 500) {
      const oldestId = this.uploadsById.keys().next().value
      if (oldestId) this.uploadsById.delete(oldestId)
    }
    return upload
  }

  resolveUpload(uploadId: string): RegisteredUpload | undefined {
    if (typeof uploadId !== 'string' || uploadId === '') return undefined
    const upload = this.uploadsById.get(uploadId)
    if (!upload) return undefined
    try {
      if (!fs.statSync(upload.path).isFile()) return undefined
    } catch {
      return undefined
    }
    return this.isAuthorizedPath(upload.path) ? upload : undefined
  }

  getActiveCloudName(): string | undefined {
    if (this.runtime.driver.mode !== 'cloud') return undefined
    try {
      const store = readCloudProfiles(cloudProfilesPath(this.pluginDir))
      if (store.activeProfileId) {
        const matched = store.profiles.find(p => p.id === store.activeProfileId)
        if (matched?.name) return matched.name
      }
    } catch {
      // fall through to configured provider label
    }
    return this.runtime.settings.cloud?.provider || undefined
  }

  async getStatus(): Promise<WorkbenchStatusDto> {
    const listed = await this.runtime.driver.workflows.list().catch(() => ({
      entries: [],
      broken: [],
      available: null,
    }))
    const svc = this.runtime.driver.nodes.status()
    const enabledCount = listed.entries.filter(e => e.surface.enabled).length
    const activeCloudName = this.getActiveCloudName()
    return {
      ok: true,
      mode: this.runtime.driver.mode,
      serviceState: svc.state,
      baseUrl: svc.baseUrl,
      ...(activeCloudName ? { activeCloudName } : {}),
      ...(typeof svc.managed === 'boolean' ? { serviceManaged: svc.managed } : {}),
      workflowCount: listed.entries.length,
      enabledWorkflowCount: enabledCount,
      activeRuns: this.runtime.driver.runs.activeCount(),
      capabilities: { ...this.runtime.driver.capabilities },
    }
  }

  async getRunStatus(promptId: string): Promise<RunStatusDto | null> {
    const mem = this.runtime.driver.runs.get(promptId)
    const preview = this.runtime.driver.runs.preview(promptId)
    const [row] = await this.db
      .select()
      .from(generationRuns)
      .where(eq(generationRuns.promptId, promptId))

    if (!mem && !row) return null

    const memState = mem?.state as RunState | undefined
    const state: RunState =
      memState && (!row || canApplyRunState(row.state, memState))
        ? memState
        : (row?.state ?? 'unknown')
    const memArtifacts: RunArtifact[] = (mem?.artifacts ?? []).map(a => ({
      path: a.path,
      ...(a.bytes !== undefined ? { bytes: a.bytes } : {}),
      ...(a.width !== undefined ? { width: a.width } : {}),
      ...(a.height !== undefined ? { height: a.height } : {}),
    }))
    const artifacts: RunArtifact[] = memArtifacts.length > 0 ? memArtifacts : (row?.artifacts ?? [])

    return {
      promptId,
      state,
      ...(mem?.queuePosition !== undefined ? { queuePosition: mem.queuePosition } : {}),
      ...(mem?.progress !== undefined ? { progress: mem.progress } : {}),
      ...(preview?.seq !== undefined ? { previewSeq: preview.seq } : {}),
      ...(artifacts.length > 0 ? { artifacts } : {}),
      ...(mem?.error ?? row?.error ? { error: (mem?.error ?? row?.error) as { code?: string; message?: string; kind?: string } } : {}),
      ...(row ? { starred: row.starred, workflowId: row.workflowId, vars: row.vars } : {}),
    }
  }

  getRunPreview(promptId: string): { mime: string; bytes: Uint8Array; seq?: number } | undefined {
    return this.runtime.driver.runs.preview(promptId)
  }

  onModuleDestroy(): void {
    this.runtime.dispose()
  }
}
