import type { AdvancePipelineInput, PipelineRunDto, StartPipelineInput } from '@atelier/shared'
import { requestJson } from './http.js'

export const pipelinesApi = {
  listPipelines: (conversationId: string) =>
    requestJson<{ pipelines: PipelineRunDto[] }>(
      `/api/conversations/${encodeURIComponent(conversationId)}/pipelines`,
    ),
  startPipeline: (input: StartPipelineInput) =>
    requestJson<PipelineRunDto>('/api/pipelines', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  getPipeline: (pipelineId: string) =>
    requestJson<PipelineRunDto>(`/api/pipelines/${encodeURIComponent(pipelineId)}`),
  advancePipeline: (pipelineId: string, input: AdvancePipelineInput) =>
    requestJson<PipelineRunDto>(`/api/pipelines/${encodeURIComponent(pipelineId)}/advance`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  cancelPipeline: (pipelineId: string) =>
    requestJson<PipelineRunDto>(`/api/pipelines/${encodeURIComponent(pipelineId)}/cancel`, {
      method: 'POST',
    }),
}
