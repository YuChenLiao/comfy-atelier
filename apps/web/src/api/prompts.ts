import type {
  CreateSkillInput,
  DuplicateSkillInput,
  PromptConfigDto,
  PromptConfigUpdateInput,
  PromptSkillDto,
  SkillKind,
  UpdateSkillInput,
} from '@atelier/shared'
import { requestJson } from './http.js'

export const promptsApi = {
  getPromptConfig: () => requestJson<PromptConfigDto>('/api/prompts/config'),

  updatePromptConfig: (body: PromptConfigUpdateInput) =>
    requestJson<PromptConfigDto>('/api/prompts/config', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),

  listSkills: (kind?: SkillKind) => {
    const qs = kind ? `?kind=${encodeURIComponent(kind)}` : ''
    return requestJson<{ skills: PromptSkillDto[] }>(`/api/skills${qs}`)
  },

  createSkill: (body: CreateSkillInput) =>
    requestJson<PromptSkillDto>('/api/skills', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  updateSkill: (id: string, body: UpdateSkillInput) =>
    requestJson<PromptSkillDto>(`/api/skills/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  duplicateSkill: (id: string, body: DuplicateSkillInput) =>
    requestJson<PromptSkillDto>(`/api/skills/${encodeURIComponent(id)}/duplicate`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  deleteSkill: (id: string) =>
    requestJson<{ ok: true; resetDefaultMode: boolean }>(`/api/skills/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
}
