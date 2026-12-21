import type {
  CloudProfileDto,
  CloudProfilesStateDto,
  CloudProfileUpsertInput,
  CloudTestInput,
  CloudTestResultDto,
  RunConfigDto,
  RunConfigUpdateInput,
} from '@atelier/shared'

async function requestComputeJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    let message = text || `HTTP ${res.status}`
    try {
      const parsed = JSON.parse(text) as { message?: unknown; error?: unknown }
      if (typeof parsed.message === 'string' && parsed.message) message = parsed.message
      else if (Array.isArray(parsed.message) && parsed.message.length > 0) message = String(parsed.message[0])
      else if (typeof parsed.error === 'string' && parsed.error) message = parsed.error
    } catch {
      // keep raw text
    }
    throw new Error(message)
  }
  return (await res.json()) as T
}

export const computeApi = {
  getCloudProfiles: () =>
    requestComputeJson<CloudProfilesStateDto>('/api/workbench/cloud/profiles'),

  saveCloudProfile: (input: CloudProfileUpsertInput) =>
    requestComputeJson<CloudProfilesStateDto & { profile: CloudProfileDto }>('/api/workbench/cloud/profiles', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  activateCloudProfile: (profileId: string | null) =>
    requestComputeJson<CloudProfilesStateDto>('/api/workbench/cloud/activate', {
      method: 'POST',
      body: JSON.stringify({ profileId }),
    }),

  deleteCloudProfile: (id: string) =>
    requestComputeJson<CloudProfilesStateDto & { deleted: boolean; resetToLocal: boolean }>(
      `/api/workbench/cloud/profiles/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  testCloudProfile: (input: CloudTestInput) =>
    requestComputeJson<CloudTestResultDto>('/api/workbench/cloud/test', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  getRunConfig: () =>
    requestComputeJson<RunConfigDto>('/api/workbench/run-config'),

  updateRunConfig: (input: RunConfigUpdateInput) =>
    requestComputeJson<RunConfigDto>('/api/workbench/run-config', {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
}
