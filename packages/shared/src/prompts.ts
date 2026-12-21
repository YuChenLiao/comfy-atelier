export type SkillKind = 'general' | 'mode'
export type SkillTrust = 'system' | 'user'
export type SkillActivation = 'off' | 'on_demand' | 'pinned'

export interface PromptSkillDto {
  id: string
  kind: SkillKind
  trust: SkillTrust
  name: string
  description: string
  body: string
  activation: SkillActivation
  /** Internal wizard modes (e.g. mode-creator) are hidden from normal default/chip pickers. */
  hidden?: boolean
  createdAt: string
  updatedAt: string
}

export interface PromptConfigDto {
  systemPrompt: string
  defaultModeId: string
  showModePicker: boolean
  effectiveDefaultModeId: string
  corePrinciplesPreview: string
  builtinSkillActivations: Record<string, SkillActivation>
}

export interface PromptConfigUpdateInput {
  systemPrompt?: string
  defaultModeId?: string
  showModePicker?: boolean
  builtinSkillActivations?: Record<string, SkillActivation>
}

export interface CreateSkillInput {
  id?: string
  kind: SkillKind
  name: string
  description?: string
  body: string
  activation?: SkillActivation
}

export interface UpdateSkillInput {
  name?: string
  description?: string
  body?: string
  activation?: SkillActivation
}

export interface DuplicateSkillInput {
  id: string
  name?: string
}
