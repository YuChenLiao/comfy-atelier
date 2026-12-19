import { Inject, Injectable, Logger } from '@nestjs/common'
import type { OnModuleDestroy } from '@nestjs/common'
import { eq } from 'drizzle-orm'
import {
  createStandaloneRuntime,
  type StandaloneRuntime,
  type ToolSpec,
} from 'agent-comfyui-workbench-core'
import type { RunArtifact, RunState, RunStatusDto, ToolsetMode, WorkbenchStatusDto } from '@atelier/shared'
import { DRIZZLE } from '../database/database.module.js'
import type { AtelierDb } from '../database/database.module.js'
import { generationRuns } from '../database/schema.js'

const TOOLSET_NAMES: Record<Exclude<ToolsetMode, 'full'>, ReadonlySet<string>> = {
  lite: new Set([
    'comfyui_doctor',
    'comfyui_workflow',
    'comfyui_run',
    'comfyui_runs',
    'comfyui_rerun',
  ]),
  core: new Set([
    'comfyui_doctor',
    'comfyui_workflow',
    'comfyui_run',
    'comfyui_runs',
    'comfyui_run_batch',
    'comfyui_rerun',
    'comfyui_workflow_edit',
    'comfyui_node_search',
  ]),
}

@Injectable()
export class WorkbenchService implements OnModuleDestroy {
  private readonly logger = new Logger('WorkbenchService')
  readonly runtime: StandaloneRuntime

  constructor(@Inject(DRIZZLE) private readonly db: AtelierDb) {
    const pluginDir = process.env.CWB_PLUGIN_DIR?.trim()
    this.runtime = createStandaloneRuntime({
      ...(pluginDir ? { pluginDir } : {}),
      logger: {
        info: msg => this.logger.log(String(msg)),
        warn: msg => this.logger.warn(String(msg)),
        error: msg => this.logger.error(String(msg)),
      },
    })
    this.logger.log(
      `已挂载 @cwb/core（mode=${this.runtime.driver.mode}, tools=${this.runtime.tools.length}, workflowsDir=${this.runtime.workflowsDir}）`,
    )
  }

  getTools(toolset: ToolsetMode = 'lite'): ToolSpec[] {
    if (toolset === 'full') return this.runtime.tools
    const allowed = TOOLSET_NAMES[toolset]
    return this.runtime.tools.filter(t => allowed.has(t.name))
  }

  get uploadsDir(): string {
    return this.runtime.uploadsDir
  }

  get outputDir(): string {
    return this.runtime.outputDir
  }

  isAuthorizedPath(filePath: string): boolean {
    return this.runtime.driver.assets.isAuthorizedPath(filePath)
  }

  async getStatus(): Promise<WorkbenchStatusDto> {
    const listed = await this.runtime.driver.workflows.list().catch(() => ({
      entries: [],
      broken: [],
      available: null,
    }))
    const svc = this.runtime.driver.nodes.status()
    const enabledCount = listed.entries.filter(e => e.surface.enabled).length
    return {
      ok: true,
      mode: this.runtime.driver.mode,
      serviceState: svc.state,
      baseUrl: svc.baseUrl,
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

    const state = (mem?.state ?? row?.state ?? 'unknown') as RunState
    const artifacts: RunArtifact[] = (mem?.artifacts ?? row?.artifacts ?? []).map(a => ({
      path: a.path,
      ...(a.bytes !== undefined ? { bytes: a.bytes } : {}),
      ...(a.width !== undefined ? { width: a.width } : {}),
      ...(a.height !== undefined ? { height: a.height } : {}),
    }))

    // 若内存运行状态已推进或落盘完成，顺手同步回 PG
    if (row && mem && (mem.state !== row.state || (artifacts.length > 0 && (row.artifacts?.length ?? 0) === 0))) {
      await this.db
        .update(generationRuns)
        .set({
          state: mem.state as RunState,
          ...(artifacts.length > 0 ? { artifacts } : {}),
          ...(mem.error ? { error: mem.error } : {}),
          ...(mem.finishedAt ? { finishedAt: new Date(mem.finishedAt) } : {}),
        })
        .where(eq(generationRuns.promptId, promptId))
    }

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
