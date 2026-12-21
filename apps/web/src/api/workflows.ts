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
import { ApiError, requestJson } from './http.js'

export class WorkflowExistsError extends Error {
  readonly workflowId: string

  constructor(workflowId: string, message: string) {
    super(message)
    this.name = 'WorkflowExistsError'
    this.workflowId = workflowId
  }
}

async function requestWorkflowJson<T>(url: string, init?: RequestInit): Promise<T> {
  try {
    return await requestJson<T>(url, init)
  } catch (err) {
    if (err instanceof ApiError && err.status === 409 && err.data?.error === 'already-exists') {
      throw new WorkflowExistsError(
        String(err.data.workflowId ?? ''),
        typeof err.data.message === 'string' ? err.data.message : '同名工作流已存在',
      )
    }
    throw err
  }
}

export const workflowApi = {
  getServiceStats: (): Promise<ServiceStatsDto> =>
    requestWorkflowJson<ServiceStatsDto>('/api/workbench/service-stats'),
  startLocalService: () =>
    requestWorkflowJson<{ ok: boolean; started: boolean; message?: string; service: { state: string } }>(
      '/api/workbench/service/start',
      { method: 'POST' },
    ),
  stopLocalService: () =>
    requestWorkflowJson<{ ok: boolean; stopped: boolean; message?: string; service: { state: string } }>(
      '/api/workbench/service/stop',
      { method: 'POST' },
    ),
  freeServiceMemory: () =>
    requestWorkflowJson<{ ok: boolean; message?: string }>('/api/workbench/service/free', { method: 'POST' }),
  interruptServiceRuns: () =>
    requestWorkflowJson<{ ok: boolean; cancelledCount: number; message?: string }>(
      '/api/workbench/service/interrupt',
      { method: 'POST' },
    ),
  discoverLocalService: () =>
    requestWorkflowJson<{ ok: boolean; recommendedBaseUrl?: string; installDir?: string }>(
      '/api/workbench/service/discover',
      { method: 'POST' },
    ),
  fetchDoctorReport: (refresh = true): Promise<DoctorReportDto> =>
    requestWorkflowJson<DoctorReportDto>(`/api/workbench/doctor?refresh=${refresh ? '1' : '0'}`),

  listWorkflows: (refresh = false): Promise<WorkflowListResponse> =>
    requestWorkflowJson<WorkflowListResponse>(`/api/workflows${refresh ? '?refresh=1' : ''}`),
  getWorkflowDetail: (id: string, refresh = false): Promise<WorkflowSurfaceDto> =>
    requestWorkflowJson<WorkflowSurfaceDto>(
      `/api/workflows/${encodeURIComponent(id)}${refresh ? '?refresh=1' : ''}`,
    ),
  updateWorkflow: (id: string, body: WorkflowUpdateInput): Promise<WorkflowUpdateResult> =>
    requestWorkflowJson<WorkflowUpdateResult>(`/api/workflows/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteWorkflow: (id: string): Promise<{ ok: true; workflowId: string }> =>
    requestWorkflowJson<{ ok: true; workflowId: string }>(`/api/workflows/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  auditWorkflows: (refresh = true): Promise<WorkflowAuditDto> =>
    requestWorkflowJson<WorkflowAuditDto>(`/api/workflows/audit?refresh=${refresh ? '1' : '0'}`),
  bootstrapWorkflows: (kinds?: string[]): Promise<WorkflowBootstrapResultDto> => {
    const qs = kinds && kinds.length > 0 ? `?kinds=${encodeURIComponent(kinds.join(','))}` : ''
    return requestWorkflowJson<WorkflowBootstrapResultDto>(`/api/workflows/bootstrap${qs}`, { method: 'POST' })
  },
  exportWorkflowBundleUrl: (id: string): string =>
    `/api/workflows/${encodeURIComponent(id)}/export-bundle`,

  importWorkflowJson: (opts: {
    name?: string
    jsonText: string
    overwrite?: boolean
  }): Promise<WorkflowImportResultDto> => {
    const form = new FormData()
    const fileName = `${(opts.name?.trim() || 'workflow').replace(/[\\/]/g, '_')}.json`
    form.append('file', new Blob([opts.jsonText], { type: 'application/json' }), fileName)
    if (opts.name?.trim()) form.append('name', opts.name.trim())
    if (opts.overwrite) form.append('overwrite', '1')
    return requestWorkflowJson<WorkflowImportResultDto>('/api/workflows/import', { method: 'POST', body: form })
  },
  importWorkflowFile: (
    file: File,
    opts?: { name?: string; overwrite?: boolean },
  ): Promise<WorkflowImportResultDto> => {
    const form = new FormData()
    form.append('file', file)
    if (opts?.name?.trim()) form.append('name', opts.name.trim())
    if (opts?.overwrite) form.append('overwrite', '1')
    return requestWorkflowJson<WorkflowImportResultDto>('/api/workflows/import', { method: 'POST', body: form })
  },
  previewWorkflowBundle: (file: File): Promise<WorkflowBundlePreviewDto> => {
    const form = new FormData()
    form.append('file', file)
    form.append('preview', '1')
    return requestWorkflowJson<WorkflowBundlePreviewDto>('/api/workflows/import-bundle', { method: 'POST', body: form })
  },
  importWorkflowBundle: (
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
    return requestWorkflowJson<WorkflowImportResultDto>('/api/workflows/import-bundle', { method: 'POST', body: form })
  },
}
