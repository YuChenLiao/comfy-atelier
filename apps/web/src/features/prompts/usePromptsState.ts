import { useCallback, useEffect, useMemo, useState } from 'react'
import type { PromptConfigDto, PromptSkillDto } from '@atelier/shared'
import { api } from '../../api/client.js'

export interface PromptsState {
  config: PromptConfigDto | null
  skills: PromptSkillDto[]
  modes: PromptSkillDto[]
  selectableModes: PromptSkillDto[]
  enabledGeneralSkills: PromptSkillDto[]
  pendingModeId: string | null
  setPendingModeId: (modeId: string | null) => void
  refresh: () => Promise<void>
}

export function usePromptsState(): PromptsState {
  const [config, setConfig] = useState<PromptConfigDto | null>(null)
  const [skills, setSkills] = useState<PromptSkillDto[]>([])
  const [pendingModeId, setPendingModeId] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      const [cfgRes, skillsRes] = await Promise.all([
        api.getPromptConfig(),
        api.listSkills(),
      ])
      setConfig(cfgRes)
      setSkills(skillsRes.skills)
    } catch {
      // keep previous state on transient network error
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const modes = useMemo(() => skills.filter(s => s.kind === 'mode'), [skills])
  const selectableModes = useMemo(() => modes.filter(s => !s.hidden), [modes])
  const enabledGeneralSkills = useMemo(
    () => skills.filter(s => s.kind === 'general' && (s.activation === 'on_demand' || s.activation === 'pinned')),
    [skills],
  )

  return {
    config,
    skills,
    modes,
    selectableModes,
    enabledGeneralSkills,
    pendingModeId,
    setPendingModeId,
    refresh,
  }
}
