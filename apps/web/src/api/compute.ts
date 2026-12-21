import type {
  CloudProfileDto,
  CloudProfilesStateDto,
  CloudProfileUpsertInput,
  CloudTestInput,
  CloudTestResultDto,
  RunConfigDto,
  RunConfigUpdateInput,
} from '@atelier/shared'
import { requestJson } from './http.js'

export const computeApi = {
  getCloudProfiles: () =>
    requestJson<CloudProfilesStateDto>('/api/workbench/cloud/profiles'),

  saveCloudProfile: (input: CloudProfileUpsertInput) =>
    requestJson<CloudProfilesStateDto & { profile: CloudProfileDto }>('/api/workbench/cloud/profiles', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  activateCloudProfile: (profileId: string | null) =>
    requestJson<CloudProfilesStateDto>('/api/workbench/cloud/activate', {
      method: 'POST',
      body: JSON.stringify({ profileId }),
    }),

  deleteCloudProfile: (id: string) =>
    requestJson<CloudProfilesStateDto & { deleted: boolean; resetToLocal: boolean }>(
      `/api/workbench/cloud/profiles/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  testCloudProfile: (input: CloudTestInput) =>
    requestJson<CloudTestResultDto>('/api/workbench/cloud/test', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  getRunConfig: () =>
    requestJson<RunConfigDto>('/api/workbench/run-config'),

  updateRunConfig: (input: RunConfigUpdateInput) =>
    requestJson<RunConfigDto>('/api/workbench/run-config', {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
}
