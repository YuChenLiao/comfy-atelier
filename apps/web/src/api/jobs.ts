import type { BackgroundJobDto, BackgroundJobsListResponse } from '@atelier/shared'
import { requestJson } from './http.js'

export const jobsApi = {
  listJobs: (limit = 20) =>
    requestJson<BackgroundJobsListResponse>(`/api/jobs?limit=${Math.max(1, Math.min(100, Math.floor(limit)))}`),
  retryJob: (jobId: string) =>
    requestJson<BackgroundJobDto>(`/api/jobs/${encodeURIComponent(jobId)}/retry`, { method: 'POST' }),
  cancelJob: (jobId: string) =>
    requestJson<BackgroundJobDto>(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' }),
}
