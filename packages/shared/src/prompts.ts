export type SkillKind = 'general' | 'mode'
export type SkillTrust = 'system' | 'user'
export type SkillActivation = 'off' | 'on_demand' | 'pinned'
export type SkillImportConflictMode = 'fail' | 'rename' | 'overwrite'

export interface SkillReferenceDto {
  /** Relative path under references/, e.g. 'references/lighting.md' */
  path: string
  description?: string
  content: string
}

export interface PromptSkillDto {
  id: string
  kind: SkillKind
  trust: SkillTrust
  name: string
  description: string
  body: string
  activation: SkillActivation
  references: SkillReferenceDto[]
  /** Internal wizard modes (e.g. mode-creator) are hidden from normal default/chip pickers. */
  hidden?: boolean
  createdAt: string
  updatedAt: string
}

export interface PromptConfigDto {
  systemPrompt: string
  defaultModeId: string
  showModePicker: boolean
  enforceChineseThinking: boolean
  effectiveDefaultModeId: string
  corePrinciplesPreview: string
  builtinSkillActivations: Record<string, SkillActivation>
}

export interface PromptConfigUpdateInput {
  systemPrompt?: string
  defaultModeId?: string
  showModePicker?: boolean
  enforceChineseThinking?: boolean
  builtinSkillActivations?: Record<string, SkillActivation>
}

export interface CreateSkillInput {
  id?: string
  kind: SkillKind
  name: string
  description?: string
  body: string
  activation?: SkillActivation
  references?: SkillReferenceDto[]
}

export interface UpdateSkillInput {
  name?: string
  description?: string
  body?: string
  activation?: SkillActivation
  references?: SkillReferenceDto[]
}

export interface DuplicateSkillInput {
  id: string
  name?: string
}

export interface SkillImportResultDto {
  skill: PromptSkillDto
  replaced: boolean
  renamedFrom?: string
  importedReferences: number
}
