import type {
  DoctorItemDto,
  DoctorReportDto,
  ServiceActiveRunDto,
  ServiceGpuDto,
  ServiceStatsDto,
} from '@atelier/shared'
import type { WorkbenchService } from './workbench.service.js'

export function summarizeGpu(raw: unknown): ServiceGpuDto[] {
  const devices = raw !== null && typeof raw === 'object' ? (raw as { devices?: unknown }).devices : undefined
  if (!Array.isArray(devices)) return []
  const out: ServiceGpuDto[] = []
  for (const device of devices) {
    if (device === null || typeof device !== 'object') continue
    const bag = device as Record<string, unknown>
    const total = Number(bag.vram_total)
    const free = Number(bag.vram_free)
    if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(free)) continue
    const safeFree = Math.max(0, Math.min(free, total))
    out.push({
      name: String(bag.name ?? 'GPU'),
      vramTotal: total,
      vramFree: safeFree,
      vramUsedPct: Math.round(((total - safeFree) / total) * 100),
    })
  }
  return out
}

function normalizeActiveRuns(rawList: unknown[]): ServiceActiveRunDto[] {
  const out: ServiceActiveRunDto[] = []
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const state = String(rec.state ?? '')
    if (state !== 'running' && state !== 'queued') continue
    const promptId = typeof rec.promptId === 'string' ? rec.promptId : ''
    if (!promptId) continue
    const progressRaw = rec.progress as { value?: unknown; max?: unknown; node?: unknown } | undefined
    out.push({
      promptId,
      workflowId: typeof rec.workflowId === 'string' ? rec.workflowId : '',
      state,
      ...(typeof rec.queuePosition === 'number' ? { queuePosition: rec.queuePosition } : {}),
      ...(progressRaw && typeof progressRaw.value === 'number' && typeof progressRaw.max === 'number'
        ? {
            progress: {
              value: progressRaw.value,
              max: progressRaw.max,
              ...(typeof progressRaw.node === 'string' ? { node: progressRaw.node } : {}),
            },
          }
        : {}),
    })
    if (out.length >= 10) break
  }
  return out
}

export async function getServiceStats(workbench: WorkbenchService): Promise<ServiceStatsDto> {
  const { driver } = workbench.runtime
  let rawStats: unknown = null
  let statsFailed = false
  try {
    rawStats = await driver.nodes.systemStats({ timeoutMs: 2_000, skipEnsure: true })
  } catch {
    statsFailed = true
    rawStats = null
  }

  let svc = driver.nodes.status()
  // Only recheck external local instances when the primary probe failed,
  // avoiding duplicate 3s probes against healthy local or cloud endpoints.
  if (driver.capabilities.localService && svc.state === 'external' && statsFailed) {
    try {
      await driver.nodes.recheckExternal()
      svc = driver.nodes.status()
    } catch {
      // keep previous status
    }
  }

  const recent = (driver.runs.list({ limit: 20 }) ?? []) as unknown[]
  const activeCloudName = workbench.getActiveCloudName?.()
  const activeCloudProvider = workbench.getActiveCloudProvider?.()
  const activeCloudProfileId = workbench.getActiveCloudProfileId?.()
  return {
    ok: true,
    mode: driver.mode,
    capabilities: { ...driver.capabilities },
    ...(activeCloudName ? { activeCloudName } : {}),
    ...(activeCloudProvider ? { activeCloudProvider } : {}),
    ...(activeCloudProfileId !== undefined ? { activeCloudProfileId } : {}),
    service: {
      state: svc.state,
      ...(typeof svc.managed === 'boolean' ? { managed: svc.managed } : {}),
      ...(svc.baseUrl ? { baseUrl: svc.baseUrl } : {}),
      ...(typeof svc.pid === 'number' ? { pid: svc.pid } : {}),
      ...(svc.detail ? { detail: svc.detail } : {}),
    },
    gpu: summarizeGpu(rawStats),
    active: normalizeActiveRuns(recent),
  }
}

export function startLocalService(workbench: WorkbenchService): {
  ok: boolean
  started: boolean
  error?: string
  message?: string
  service: { state: string; managed?: boolean; baseUrl?: string; detail?: string }
} {
  const { driver } = workbench.runtime
  if (!driver.capabilities.localService) {
    return {
      ok: false,
      started: false,
      error: 'cloud-mode',
      message: '当前处于云端模式，无需启动本机 ComfyUI。',
      service: driver.nodes.status(),
    }
  }
  void driver.nodes.start().catch(() => {
    // failure details surface through driver.nodes.status().detail
  })
  return {
    ok: true,
    started: true,
    service: { ...driver.nodes.status(), state: 'starting' },
  }
}

export function stopLocalService(workbench: WorkbenchService): {
  ok: boolean
  stopped: boolean
  message?: string
  service: { state: string; managed?: boolean; baseUrl?: string; detail?: string }
} {
  const { driver } = workbench.runtime
  if (!driver.capabilities.localService) {
    return {
      ok: true,
      stopped: false,
      message: '当前处于云端模式，无本机 ComfyUI 进程可停止。',
      service: driver.nodes.status(),
    }
  }
  const stopped = driver.nodes.stop()
  return {
    ok: true,
    stopped,
    service: driver.nodes.status(),
    ...(stopped ? {} : { message: '没有由 Atelier 启动的本机进程，未停止任何实例。' }),
  }
}

export async function freeServiceMemory(workbench: WorkbenchService): Promise<{ ok: boolean; message?: string }> {
  try {
    await workbench.runtime.driver.runs.free()
    return { ok: true }
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) }
  }
}

export async function discoverLocalService(workbench: WorkbenchService): Promise<Record<string, unknown>> {
  const { driver } = workbench.runtime
  if (!driver.capabilities.localService || typeof driver.nodes.discover !== 'function') {
    return { ok: true, candidates: [], installedDirs: [] }
  }
  const found = await driver.nodes.discover()
  return { ok: true, ...(found && typeof found === 'object' ? (found as Record<string, unknown>) : {}) }
}

export async function runServiceDoctor(
  workbench: WorkbenchService,
  refresh = true,
): Promise<DoctorReportDto> {
  const report = await workbench.runtime.driver.nodes.doctor({ refresh })
  const items: DoctorItemDto[] = (report.items ?? []).map(item => ({
    id: item.id,
    level: item.level,
    title: item.title,
    detail: item.detail,
    ...(item.fix ? { fix: item.fix } : {}),
    ...(item.action ? { action: { kind: item.action.kind, label: item.action.label } } : {}),
  }))
  return {
    ok: report.ok === true,
    items,
  }
}
