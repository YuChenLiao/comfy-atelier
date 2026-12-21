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
import { isAuthorized, rootsOf } from 'agent-comfyui-workbench-core/authz'
import { ComfyClient, ComfySupervisor, TerminalBuffer } from 'agent-comfyui-workbench-core/comfy'
import { createWorkbenchDriver } from 'agent-comfyui-workbench-core/driver'
import type { WorkbenchDriver } from 'agent-comfyui-workbench-core/driver'
import {
  canonical,
  cloudProfilesPath,
  effectiveProgressStream,
  effectiveRunWait,
  pluginDataDir,
  resolveEffectiveCloudSettings,
  resolveSettings,
} from 'agent-comfyui-workbench-core/foundation'
import type { CloudProfile, CloudProfilesFile, LoggerLike, Settings } from 'agent-comfyui-workbench-core/foundation'
import {
  composeTool,
  createToolDepsFromDriver,
  doctorTool,
  nodeSearchTool,
  rerunTool,
  resetNodeIndexCache,
  runBatchTool,
  runsTool,
  runTool,
  workflowEditTool,
  workflowTool,
} from 'agent-comfyui-workbench-core/tools'
import type { Override } from 'agent-comfyui-workbench-core/tools'
import type {
  ActiveCloudSummaryDto,
  CloudProviderId,
  RunArtifact,
  RunState,
  RunStatusDto,
  RunWaitMode,
  WorkbenchStatusDto,
} from '@atelier/shared'
import { DRIZZLE } from '../database/database.module.js'
import type { AtelierDb } from '../database/database.module.js'
import { generationRuns } from '../database/schema.js'
import { SettingsService } from '../settings/settings.service.js'
import { createLiveWorkbenchDriver } from './live-driver.js'
import type { LiveWorkbenchDriverController } from './live-driver.js'
import { canApplyRunState } from './run-state.js'
import { readRunToggles } from './run-toggles.js'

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

function readConfigJson(filePath: string): Record<string, unknown> {
  try {
    if (!fs.existsSync(filePath)) return {}
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

function toCloudProviderId(raw: string | undefined): CloudProviderId | undefined {
  if (raw === 'comfy-cloud' || raw === 'runninghub' || raw === 'custom-comfy') return raw
  return undefined
}

@Injectable()
export class WorkbenchService implements OnModuleDestroy {
  private readonly logger = new Logger('WorkbenchService')
  private readonly cwbLogger: LoggerLike
  private readonly baseRuntime: StandaloneRuntime
  private readonly liveDriverCtrl: LiveWorkbenchDriverController
  readonly runtime: StandaloneRuntime
  private readonly mediaRoots: string[]
  private readonly uploadsById = new Map<string, RegisteredUpload>()
  private readonly resolvedPluginDir: string
  private readonly profilesFilePath: string
  private readonly togglesFilePath: string
  private readonly baseSettings: Settings
  private currentSettings: Settings
  private activeCloudProfile: CloudProfile | null
  private localSupervisor: ComfySupervisor | undefined
  private localTerminal: TerminalBuffer | undefined
  private localClient: ComfyClient | undefined
  private readonly tools: ToolSpec[]

  constructor(
    @Inject(DRIZZLE) private readonly db: AtelierDb,
    @Optional() @Inject(SettingsService) private readonly settings?: SettingsService,
  ) {
    const customPluginDir = process.env.CWB_PLUGIN_DIR?.trim() || undefined
    this.resolvedPluginDir = customPluginDir ?? pluginDataDir()
    this.profilesFilePath = cloudProfilesPath(this.resolvedPluginDir)
    this.togglesFilePath = path.join(this.resolvedPluginDir, 'settings.json')
    this.cwbLogger = {
      info: (msg: unknown) => this.logger.log(String(msg)),
      warn: (msg: unknown) => this.logger.warn(String(msg)),
      error: (msg: unknown) => this.logger.error(String(msg)),
    }

    const configPath = path.join(this.resolvedPluginDir, 'config.json')
    this.baseSettings = resolveSettings(readConfigJson(configPath), process.env)

    let bootedFallback = false
    let booted: StandaloneRuntime
    try {
      booted = createStandaloneRuntime({
        ...(customPluginDir ? { pluginDir: customPluginDir } : {}),
        logger: this.cwbLogger,
      })
    } catch (error) {
      bootedFallback = true
      this.logger.warn(
        `云端驱动初始化失败（${error instanceof Error ? error.message : String(error)}），已自动降级为本机模式以便修复配置`,
      )
      booted = createStandaloneRuntime({
        ...(customPluginDir ? { pluginDir: customPluginDir } : {}),
        cloudProfileId: null,
        logger: this.cwbLogger,
      })
    }
    this.baseRuntime = booted
    this.currentSettings = booted.settings

    if (bootedFallback || booted.driver.mode !== 'cloud') {
      this.activeCloudProfile = null
    } else {
      try {
        this.activeCloudProfile = resolveEffectiveCloudSettings(this.baseSettings, process.env, {
          filePath: this.profilesFilePath,
        }).activeProfile
      } catch {
        this.activeCloudProfile = null
      }
    }

    if (booted.driver.mode === 'local') {
      this.localSupervisor = booted.supervisor
      this.localTerminal = booted.terminal
      this.localClient = booted.client
    }

    this.liveDriverCtrl = createLiveWorkbenchDriver({
      initialDriver: booted.driver,
      baseDriver: booted.driver,
      runs: booted.runs,
      isProgressStreamEnabled: () => this.isProgressStreamEnabled(),
    })

    // Expose a live runtime view whose `driver`, `settings`, and `client`
    // reflect hot-switched state while preserving `runs` / `materialRegistry`.
    const self = this
    this.runtime = {
      get settings() { return self.currentSettings },
      get driver() { return self.liveDriverCtrl.driver },
      get tools() { return self.tools },
      materialRegistry: booted.materialRegistry,
      runs: booted.runs,
      index: booted.index,
      skillGate: booted.skillGate,
      get client() { return self.currentSettings.mode === 'local' ? self.localClient : undefined },
      get supervisor() { return self.localSupervisor },
      get terminal() { return self.localTerminal },
      workflowsDir: booted.workflowsDir,
      outputDir: booted.outputDir,
      uploadsDir: booted.uploadsDir,
      dispose: () => this.disposeRuntime(),
    }

    // Bind all 9 driver-dependent tools ONCE against `liveDriver` without a
    // static `client` so `@cwb/core`'s `shouldUseDriverRuns()` is always true
    // and every local + cloud submission/poll/cancel routes through `taskDrivers`.
    const sharedOverrides = new Map<string, Override[]>()
    const sharedDeps = createToolDepsFromDriver(this.liveDriverCtrl.driver, {
      workflowsDir: booted.workflowsDir,
      outputDir: booted.outputDir,
      uploadsDir: () => booted.uploadsDir,
      index: booted.index,
      runs: booted.runs,
      skillGate: booted.skillGate,
      materialRegistry: booted.materialRegistry,
      overrides: sharedOverrides,
      logger: this.cwbLogger,
      timeoutMs: this.baseSettings.timeoutMs,
      pollIntervalMs: this.baseSettings.pollIntervalMs,
      runWaitMaxMs: this.baseSettings.runWaitMaxMs,
      progressStream: () => this.isProgressStreamEnabled(),
      workflowSkillGate: () => this.currentSettings.workflowSkillGate,
      runWait: () => this.getEffectiveRunWait(),
      notifyMode: () => this.settings?.getReactiveFollowupSync() ?? 'done-only',
    })
    const overridesByName = new Map<string, ToolSpec>([
      ['comfyui_doctor', doctorTool({ driver: this.liveDriverCtrl.driver, getSettings: () => this.currentSettings })],
      ['comfyui_workflow', workflowTool(sharedDeps)],
      ['comfyui_compose', composeTool(sharedDeps)],
      ['comfyui_runs', runsTool(sharedDeps)],
      ['comfyui_node_search', nodeSearchTool(sharedDeps)],
      ['comfyui_run', runTool(sharedDeps)],
      ['comfyui_workflow_edit', workflowEditTool(sharedDeps)],
      ['comfyui_run_batch', runBatchTool(sharedDeps)],
      ['comfyui_rerun', rerunTool(sharedDeps)],
    ])
    this.tools = booted.tools.map(t => overridesByName.get(t.name) ?? t)

    this.logger.log(
      `已挂载 @cwb/core（mode=${this.runtime.driver.mode}, tools=${this.tools.length}, workflowsDir=${this.runtime.workflowsDir}）`,
    )
    this.mediaRoots = [booted.outputDir, booted.uploadsDir].map(dir => fs.realpathSync.native(dir))
  }

  private ensureLocalDeps(): { supervisor: ComfySupervisor; terminal: TerminalBuffer; client: ComfyClient } {
    if (!this.localTerminal) {
      this.localTerminal = new TerminalBuffer(2000)
    }
    if (!this.localSupervisor) {
      const terminal = this.localTerminal
      this.localSupervisor = new ComfySupervisor({
        baseUrl: this.baseSettings.baseUrl,
        autoDetect: this.baseSettings.autoDetect,
        autoStart: this.baseSettings.autoStart,
        ...(this.baseSettings.startCommand.length === 0 ? {} : { startCommand: this.baseSettings.startCommand }),
        readyTimeoutMs: this.baseSettings.readyTimeoutMs,
        idleShutdownMs: this.baseSettings.idleShutdownMs,
        logger: this.cwbLogger,
        onOutput: (stream, text) => terminal.push(stream, text),
      })
    }
    if (!this.localClient) {
      const supervisor = this.localSupervisor
      this.localClient = new ComfyClient({
        baseUrl: () => supervisor.status().baseUrl,
        headers: this.baseSettings.headers,
        requestTimeoutMs: this.baseSettings.timeoutMs,
        viewTimeoutMs: this.baseSettings.viewTimeoutMs,
        ensure: () => supervisor.ensureReady(),
      })
    }
    return {
      supervisor: this.localSupervisor,
      terminal: this.localTerminal,
      client: this.localClient,
    }
  }

  private buildDriver(targetSettings: Settings): WorkbenchDriver {
    const outputDir = this.baseRuntime.outputDir
    const hostRoots = { cwd: process.cwd(), workspaces: [] as string[] }
    const assertWritable = (dir: string): void => {
      const roots = rootsOf({ ...targetSettings, resolvedOutputDir: outputDir }, hostRoots)
      if (roots.length === 0 || isAuthorized(canonical(dir), roots)) return
      throw new Error(`输出目录不在授权范围内：${dir}`)
    }
    const localDeps = targetSettings.mode === 'local' ? this.ensureLocalDeps() : undefined
    return createWorkbenchDriver({
      settings: targetSettings,
      ...(localDeps ? { client: localDeps.client, supervisor: localDeps.supervisor, terminal: localDeps.terminal } : {}),
      runs: this.baseRuntime.runs,
      workflowsDir: this.baseRuntime.workflowsDir,
      outputDir,
      uploadsDir: this.baseRuntime.uploadsDir,
      materialRegistry: this.baseRuntime.materialRegistry,
      resolveHostDirs: () => hostRoots,
      assertWritable,
      resolveOutputDirFor: () => outputDir,
      logger: this.cwbLogger,
    })
  }

  /**
   * Validates and hot-switches the active `WorkbenchDriver` without restarting
   * the server or dropping `RunRegistry` / `MaterialRegistry` subscriptions.
   * `commit` runs ONLY after `buildDriver` succeeds.
   */
  refreshDriver(options?: { store?: CloudProfilesFile; commit?: () => void }): void {
    const next = resolveEffectiveCloudSettings(this.baseSettings, process.env, {
      filePath: this.profilesFilePath,
      ...(options?.store ? { store: options.store } : {}),
    })
    const nextDriver = this.buildDriver(next.settings)
    options?.commit?.()
    this.currentSettings = next.settings
    this.activeCloudProfile = next.activeProfile
    this.liveDriverCtrl.setDriver(nextDriver)
    this.localClient?.invalidateObjectInfo()
    resetNodeIndexCache()
    this.logger.log(
      `算力驱动热切换完成：mode=${nextDriver.mode}${this.activeCloudProfile ? ` (${this.activeCloudProfile.name})` : ''}`,
    )
  }

  getPluginDir(): string {
    return this.resolvedPluginDir
  }

  getProfilesFilePath(): string {
    return this.profilesFilePath
  }

  getTogglesFilePath(): string {
    return this.togglesFilePath
  }

  getCurrentSettings(): Settings {
    return this.currentSettings
  }

  isProgressStreamEnabled(): boolean {
    return effectiveProgressStream(this.currentSettings, readRunToggles(this.togglesFilePath))
  }

  getEffectiveRunWait(): RunWaitMode {
    return effectiveRunWait(this.currentSettings, readRunToggles(this.togglesFilePath))
  }

  isPerTaskPrompt(promptId: string): boolean {
    return this.liveDriverCtrl.isPerTaskPrompt(promptId)
  }

  getTools(): ToolSpec[] {
    return this.tools
  }

  get uploadsDir(): string {
    return this.baseRuntime.uploadsDir
  }

  get outputDir(): string {
    return this.baseRuntime.outputDir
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

  getActiveCloudSummary(): ActiveCloudSummaryDto | null {
    if (this.activeCloudProfile) {
      return {
        id: this.activeCloudProfile.id,
        name: this.activeCloudProfile.name,
        provider: this.activeCloudProfile.provider,
      }
    }
    if (this.runtime.driver.mode === 'cloud') {
      return {
        id: 'config',
        name: this.currentSettings.cloud.provider,
        provider: this.currentSettings.cloud.provider,
      }
    }
    return null
  }

  getActiveCloudName(): string | undefined {
    return this.getActiveCloudSummary()?.name
  }

  getActiveCloudProvider(): CloudProviderId | undefined {
    if (this.runtime.driver.mode !== 'cloud') return undefined
    return toCloudProviderId(this.activeCloudProfile?.provider ?? this.currentSettings.cloud.provider)
  }

  getActiveCloudProfileId(): string | null {
    return this.activeCloudProfile?.id ?? null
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
    const activeCloudProvider = this.getActiveCloudProvider()
    return {
      ok: true,
      mode: this.runtime.driver.mode,
      serviceState: svc.state,
      baseUrl: svc.baseUrl,
      ...(activeCloudName ? { activeCloudName } : {}),
      ...(activeCloudProvider ? { activeCloudProvider } : {}),
      activeCloudProfileId: this.getActiveCloudProfileId(),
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

  private disposeRuntime(): void {
    if (this.localSupervisor && this.localSupervisor !== this.baseRuntime.supervisor) {
      this.localSupervisor.dispose()
      this.localSupervisor = undefined
    }
    this.baseRuntime.dispose()
  }

  onModuleDestroy(): void {
    this.disposeRuntime()
  }
}
