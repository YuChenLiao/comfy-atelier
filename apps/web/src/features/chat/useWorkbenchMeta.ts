import { useCallback, useState } from 'react'
import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import type { LlmProviderId, ModelInfo, WorkbenchStatusDto, WorkflowListItemDto } from '@atelier/shared'
import { api } from '../../api/client.js'
import { appQueryClient, QUERY_KEYS } from '../../state/query-cache.js'

export function useWorkbenchMeta(args: {
  providerRef: MutableRefObject<LlmProviderId>
  setModel: Dispatch<SetStateAction<string>>
}) {
  const { providerRef, setModel } = args
  const [workbench, setWorkbench] = useState<WorkbenchStatusDto | null>(null)
  const [models, setModels] = useState<ModelInfo[]>([])
  const [workflows, setWorkflows] = useState<WorkflowListItemDto[]>([])

  const refreshModels = useCallback(async () => {
    try {
      await appQueryClient.cancelQueries({ queryKey: QUERY_KEYS.models })
      const res = await appQueryClient.fetchQuery({
        queryKey: QUERY_KEYS.models,
        queryFn: () => api.listModels(),
        staleTime: 0,
      })
      setModels(res.models)
      if (res.models.length > 0) {
        setModel(prev => prev || res.models.find(m => m.provider === providerRef.current)?.id || '')
      }
    } catch {
      // Preserve previous model list on transient fetch errors
    }
  }, [providerRef, setModel])

  const refreshWorkflows = useCallback(() => {
    void appQueryClient.cancelQueries({ queryKey: QUERY_KEYS.workflows })
      .then(() => appQueryClient.fetchQuery({
        queryKey: QUERY_KEYS.workflows,
        queryFn: () => api.listWorkflows(),
        staleTime: 0,
      }))
      .then(r => setWorkflows(r.workflows))
      .catch(() => {})
  }, [])

  const refreshWorkbench = useCallback(() => {
    void appQueryClient.cancelQueries({ queryKey: QUERY_KEYS.workbench })
      .then(() => appQueryClient.fetchQuery({
        queryKey: QUERY_KEYS.workbench,
        queryFn: () => api.getWorkbenchStatus(),
        staleTime: 0,
      }))
      .then(setWorkbench)
      .catch(() => {})
    refreshWorkflows()
  }, [refreshWorkflows])

  return {
    workbench,
    setWorkbench,
    models,
    workflows,
    setWorkflows,
    refreshModels,
    refreshWorkflows,
    refreshWorkbench,
  }
}
