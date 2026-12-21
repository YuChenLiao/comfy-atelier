import type { BackgroundJobDto, BackgroundJobsListResponse } from '@atelier/shared'
import { requestJson } from './http.js'

export const jobsApi = {
  listJobs: (limit = 20, signal?: AbortSignal) => {
    const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(100, Math.floor(limit))) : 20
    return requestJson<BackgroundJobsListResponse>(
      `/api/jobs?limit=${safeLimit}`,
      signal ? { signal } : undefined,
    )
  },
  retryJob: (jobId: string) =>
    requestJson<BackgroundJobDto>(`/api/jobs/${encodeURIComponent(jobId)}/retry`, { method: 'POST' }),
  cancelJob: (jobId: string) =>
    requestJson<BackgroundJobDto>(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' }),
}
