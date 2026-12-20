import type {
  DoctorReportDto,
  ServiceStatsDto,
  WorkflowAuditDto,
  WorkflowBootstrapResultDto,
  WorkflowBundlePreviewDto,
  WorkflowImportResultDto,
  WorkflowListResponse,
  WorkflowSurfaceDto,
  WorkflowUpdateInput,
  WorkflowUpdateResult,
} from '@atelier/shared'

export class WorkflowExistsError extends Error {
  readonly workflowId: string

  constructor(workflowId: string, message: string) {
    super(message)
    this.name = 'WorkflowExistsError'
    this.workflowId = workflowId
  }
}

async function parseJsonOrThrow<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
  if (res.status === 409 && data?.error === 'already-exists') {
    throw new WorkflowExistsError(
      String(data.workflowId ?? ''),
      typeof data.message === 'string' ? data.message : '同名工作流已存在',
    )
  }
  if (!res.ok) {
    const rawMsg = data?.message
    const message = Array.isArray(rawMsg)
      ? rawMsg.join('; ')
      : typeof rawMsg === 'string'
        ? rawMsg
        : `请求失败 (${res.status})`
    throw new Error(message)
  }
  return data as unknown as T
}

export const workflowApi = {
  getServiceStats: async (): Promise<ServiceStatsDto> =>
    parseJsonOrThrow<ServiceStatsDto>(await fetch('/api/workbench/service-stats')),
  startLocalService: async () =>
    parseJsonOrThrow<{ ok: boolean; started: boolean; message?: string; service: { state: string } }>(
      await fetch('/api/workbench/service/start', { method: 'POST' }),
    ),
  stopLocalService: async () =>
    parseJsonOrThrow<{ ok: boolean; stopped: boolean; message?: string; service: { state: string } }>(
      await fetch('/api/workbench/service/stop', { method: 'POST' }),
    ),
  freeServiceMemory: async () =>
    parseJsonOrThrow<{ ok: boolean; message?: string }>(
      await fetch('/api/workbench/service/free', { method: 'POST' }),
    ),
  interruptServiceRuns: async () =>
    parseJsonOrThrow<{ ok: boolean; cancelledCount: number; message?: string }>(
      await fetch('/api/workbench/service/interrupt', { method: 'POST' }),
    ),
  discoverLocalService: async () =>
    parseJsonOrThrow<{ ok: boolean; recommendedBaseUrl?: string; installDir?: string }>(
      await fetch('/api/workbench/service/discover', { method: 'POST' }),
    ),
  fetchDoctorReport: async (refresh = true): Promise<DoctorReportDto> =>
    parseJsonOrThrow<DoctorReportDto>(await fetch(`/api/workbench/doctor?refresh=${refresh ? '1' : '0'}`)),

  listWorkflows: async (refresh = false): Promise<WorkflowListResponse> =>
    parseJsonOrThrow<WorkflowListResponse>(await fetch(`/api/workflows${refresh ? '?refresh=1' : ''}`)),
  getWorkflowDetail: async (id: string, refresh = false): Promise<WorkflowSurfaceDto> =>
    parseJsonOrThrow<WorkflowSurfaceDto>(
      await fetch(`/api/workflows/${encodeURIComponent(id)}${refresh ? '?refresh=1' : ''}`),
    ),
  updateWorkflow: async (id: string, body: WorkflowUpdateInput): Promise<WorkflowUpdateResult> =>
    parseJsonOrThrow<WorkflowUpdateResult>(
      await fetch(`/api/workflows/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    ),
  deleteWorkflow: async (id: string): Promise<{ ok: true; workflowId: string }> =>
    parseJsonOrThrow<{ ok: true; workflowId: string }>(
      await fetch(`/api/workflows/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    ),
  auditWorkflows: async (refresh = true): Promise<WorkflowAuditDto> =>
    parseJsonOrThrow<WorkflowAuditDto>(await fetch(`/api/workflows/audit?refresh=${refresh ? '1' : '0'}`)),
  bootstrapWorkflows: async (kinds?: string[]): Promise<WorkflowBootstrapResultDto> => {
    const qs = kinds && kinds.length > 0 ? `?kinds=${encodeURIComponent(kinds.join(','))}` : ''
    return parseJsonOrThrow<WorkflowBootstrapResultDto>(
      await fetch(`/api/workflows/bootstrap${qs}`, { method: 'POST' }),
    )
  },
  exportWorkflowBundleUrl: (id: string): string =>
    `/api/workflows/${encodeURIComponent(id)}/export-bundle`,

  importWorkflowJson: async (opts: {
    name?: string
    jsonText: string
    overwrite?: boolean
  }): Promise<WorkflowImportResultDto> => {
    // Send pasted JSON as a Blob in FormData so multi-MB graphs bypass Express's 100KB JSON limit.
    const form = new FormData()
    const fileName = `${(opts.name?.trim() || 'workflow').replace(/[\\/]/g, '_')}.json`
    form.append('file', new Blob([opts.jsonText], { type: 'application/json' }), fileName)
    if (opts.name?.trim()) form.append('name', opts.name.trim())
    if (opts.overwrite) form.append('overwrite', '1')
    return parseJsonOrThrow<WorkflowImportResultDto>(
      await fetch('/api/workflows/import', { method: 'POST', body: form }),
    )
  },
  importWorkflowFile: async (
    file: File,
    opts?: { name?: string; overwrite?: boolean },
  ): Promise<WorkflowImportResultDto> => {
    const form = new FormData()
    form.append('file', file)
    if (opts?.name?.trim()) form.append('name', opts.name.trim())
    if (opts?.overwrite) form.append('overwrite', '1')
    return parseJsonOrThrow<WorkflowImportResultDto>(
      await fetch('/api/workflows/import', { method: 'POST', body: form }),
    )
  },
  previewWorkflowBundle: async (file: File): Promise<WorkflowBundlePreviewDto> => {
    const form = new FormData()
    form.append('file', file)
    form.append('preview', '1')
    return parseJsonOrThrow<WorkflowBundlePreviewDto>(
      await fetch('/api/workflows/import-bundle', { method: 'POST', body: form }),
    )
  },
  importWorkflowBundle: async (
    file: File,
    opts?: { workflowId?: string; overwrite?: boolean; modelMap?: Record<string, string> },
  ): Promise<WorkflowImportResultDto> => {
    const form = new FormData()
    form.append('file', file)
    if (opts?.workflowId?.trim()) form.append('workflowId', opts.workflowId.trim())
    if (opts?.overwrite) form.append('overwrite', '1')
    if (opts?.modelMap && Object.keys(opts.modelMap).length > 0) {
      form.append('modelMap', JSON.stringify(opts.modelMap))
    }
    return parseJsonOrThrow<WorkflowImportResultDto>(
      await fetch('/api/workflows/import-bundle', { method: 'POST', body: form }),
    )
  },
}
