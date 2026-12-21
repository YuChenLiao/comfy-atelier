import type {
  CreateSkillInput,
  DuplicateSkillInput,
  PromptConfigDto,
  PromptConfigUpdateInput,
  PromptSkillDto,
  SkillImportConflictMode,
  SkillImportResultDto,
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

  exportSkillUrl: (id: string, format?: 'zip' | 'md') => {
    const qs = format ? `?format=${format}` : ''
    return `/api/skills/${encodeURIComponent(id)}/export${qs}`
  },

  importSkill: (file: File, opts?: { kind?: SkillKind; conflict?: SkillImportConflictMode }) => {
    const form = new FormData()
    form.append('file', file)
    if (opts?.kind) form.append('kind', opts.kind)
    if (opts?.conflict) form.append('conflict', opts.conflict)
    return requestJson<SkillImportResultDto>('/api/skills/import', {
      method: 'POST',
      body: form,
    })
  },
}
