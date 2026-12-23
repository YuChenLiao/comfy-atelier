import { sql } from 'drizzle-orm'
import {
  bigint,
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import type {
  AssetKind,
  BackgroundJobStatus,
  ContextCompactionSummary,
  LlmProviderId,
  LlmThinkingLevel,
  MaterialMediaDto,
  MaterialRole,
  MemoryProposalAppliedResult,
  MemoryProposalPayload,
  MemoryProposalStatus,
  MemoryProposalTargetType,
  MessagePart,
  MessageRole,
  PipelineDraftCandidateDto,
  PipelinePickMode,
  PipelineRefineConfigDto,
  PipelineStatus,
  RagSourceType,
  RunArtifact,
  RunState,
  SkillActivation,
  SkillKind,
  SkillReferenceDto,
} from '@atelier/shared'

export interface ConversationModeSnapshot {
  id: string
  name: string
  description: string
  body: string
  references?: SkillReferenceDto[]
}

export const conversations = pgTable('conversations', {
  id: uuid('id').defaultRandom().primaryKey(),
  title: text('title').notNull().default('新画室对话'),
  provider: text('provider').$type<LlmProviderId>().notNull().default('deepseek'),
  model: text('model').notNull().default('deepseek-chat'),
  thinkingLevel: text('thinking_level').$type<LlmThinkingLevel>().notNull().default('auto'),
  modeId: text('mode_id').notNull().default('free'),
  modeSnapshot: jsonb('mode_snapshot').$type<ConversationModeSnapshot | null>(),
  enabledToolGroups: jsonb('enabled_tool_groups').$type<string[]>().notNull().default([]),
  compactBeforeSeq: bigint('compact_before_seq', { mode: 'number' }).notNull().default(0),
  contextEpoch: integer('context_epoch').notNull().default(0),
  compactSummary: jsonb('compact_summary').$type<ContextCompactionSummary | null>(),
  pinned: boolean('pinned').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})

export const messages = pgTable('messages', {
  id: uuid('id').defaultRandom().primaryKey(),
  seq: bigserial('seq', { mode: 'number' }).notNull(),
  conversationId: uuid('conversation_id')
    .notNull()
    .references(() => conversations.id, { onDelete: 'cascade' }),
  role: text('role').$type<MessageRole>().notNull(),
  parts: jsonb('parts').$type<MessagePart[]>().notNull().default([]),
  tokenUsage: jsonb('token_usage').$type<{
    promptTokens?: number
    completionTokens?: number
    totalTokens?: number
    cachedTokens?: number
    provider?: string
    model?: string
  } | null>(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, t => [
  index('idx_messages_conversation_created').on(t.conversationId, t.createdAt),
  index('idx_messages_conversation_seq').on(t.conversationId, t.seq),
])

export const generationRuns = pgTable('generation_runs', {
  promptId: text('prompt_id').primaryKey(),
  conversationId: uuid('conversation_id')
    .notNull()
    .references(() => conversations.id, { onDelete: 'cascade' }),
  messageId: uuid('message_id'),
  toolCallId: text('tool_call_id'),
  workflowId: text('workflow_id').notNull().default(''),
  workflowHash: text('workflow_hash'),
  state: text('state').$type<RunState>().notNull().default('queued'),
  vars: jsonb('vars').$type<Record<string, unknown>>().notNull().default({}),
  artifacts: jsonb('artifacts').$type<RunArtifact[]>().notNull().default([]),
  starred: boolean('starred').notNull().default(false),
  error: jsonb('error').$type<{ code?: string; message?: string; kind?: string } | null>(),
  parentPromptId: text('parent_prompt_id'),
  parentAssetId: uuid('parent_asset_id'),
  submittedAt: timestamp('submitted_at', { withTimezone: true }).defaultNow().notNull(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
}, t => [
  index('idx_runs_conversation_submitted').on(t.conversationId, t.submittedAt.desc()),
  index('idx_runs_parent_prompt').on(t.parentPromptId).where(sql`${t.parentPromptId} IS NOT NULL`),
  index('idx_runs_parent_asset').on(t.parentAssetId).where(sql`${t.parentAssetId} IS NOT NULL`),
])

export const appSettings = pgTable('app_settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})

export const assets = pgTable('assets', {
  id: uuid('id').defaultRandom().primaryKey(),
  filePath: text('file_path').notNull().unique(),
  fileName: text('file_name').notNull(),
  kind: text('kind').$type<AssetKind>().notNull().default('image'),
  mime: text('mime').notNull().default('image/png'),
  bytes: integer('bytes'),
  width: integer('width'),
  height: integer('height'),
  promptId: text('prompt_id').references(() => generationRuns.promptId, { onDelete: 'set null' }),
  conversationId: uuid('conversation_id').references(() => conversations.id, { onDelete: 'set null' }),
  workflowId: text('workflow_id').notNull().default(''),
  checkpoint: text('checkpoint').notNull().default(''),
  positivePrompt: text('positive_prompt').notNull().default(''),
  negativePrompt: text('negative_prompt').notNull().default(''),
  seed: text('seed').notNull().default(''),
  vars: jsonb('vars').$type<Record<string, unknown>>().notNull().default({}),
  favorite: boolean('favorite').notNull().default(false),
  trashedAt: timestamp('trashed_at', { withTimezone: true }),
  parentPromptId: text('parent_prompt_id'),
  parentAssetId: uuid('parent_asset_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, t => [
  index('idx_assets_active_created').on(t.trashedAt, t.createdAt.desc()),
  index('idx_assets_favorite').on(t.favorite, t.createdAt.desc()).where(sql`${t.trashedAt} IS NULL`),
  index('idx_assets_workflow').on(t.workflowId).where(sql`${t.trashedAt} IS NULL`),
  index('idx_assets_prompt_id').on(t.promptId),
  index('idx_assets_parent_prompt').on(t.parentPromptId).where(sql`${t.parentPromptId} IS NOT NULL`),
  index('idx_assets_parent_asset').on(t.parentAssetId).where(sql`${t.parentAssetId} IS NOT NULL`),
])

export const materialEntries = pgTable('material_entries', {
  id: text('id').primaryKey(),
  role: text('role').$type<MaterialRole>().notNull().default('character'),
  name: text('name').notNull(),
  en: text('en'),
  subtitle: text('subtitle'),
  description: text('description'),
  taxonomy: jsonb('taxonomy').$type<string[]>().notNull().default(['默认分类']),
  tags: jsonb('tags').$type<string[]>().notNull().default([]),
  prompt: text('prompt'),
  negativePrompt: text('negative_prompt'),
  adult: boolean('adult').notNull().default(false),
  media: jsonb('media').$type<MaterialMediaDto[]>().notNull().default([]),
  extra: jsonb('extra').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, t => [
  index('idx_material_entries_role_created').on(t.role, t.createdAt.desc()),
])

export const materialCollections = pgTable('material_collections', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description'),
  palette: text('palette'),
  refs: jsonb('refs').$type<string[]>().notNull().default([]),
  prompt: text('prompt'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, t => [
  index('idx_material_collections_created').on(t.createdAt.desc()),
])

/**
 * 注意：embedding vector(768) 列刻意不声明在此 Drizzle 表定义中。
 * 原因：无 pgvector 扩展的外部 PG 不会创建该列，省略后常规 Drizzle 查询不会崩溃，
 * 且 hash 增量比对不会白白反序列化 768 维浮点数组；向量读写统一走 db.execute(sql...)。
 */
export const ragChunks = pgTable('rag_chunks', {
  id: text('id').primaryKey(),
  sourceType: text('source_type').$type<RagSourceType>().notNull(),
  sourceId: text('source_id').notNull(),
  pack: text('pack'),
  title: text('title').notNull(),
  content: text('content').notNull(),
  searchText: text('search_text').notNull(),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  contentHash: text('content_hash').notNull(),
  embeddingModel: text('embedding_model'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, t => [
  uniqueIndex('idx_rag_chunks_source_uniq').on(t.sourceType, t.sourceId),
  index('idx_rag_chunks_source_type').on(t.sourceType),
  index('idx_rag_chunks_pack').on(t.pack),
])

export const promptSkills = pgTable('prompt_skills', {
  id: text('id').primaryKey(),
  kind: text('kind').$type<SkillKind>().notNull(),
  name: text('name').notNull(),
  description: text('description').notNull().default(''),
  body: text('body').notNull().default(''),
  activation: text('activation').$type<SkillActivation>().notNull().default('on_demand'),
  references: jsonb('ref_docs').$type<SkillReferenceDto[]>().notNull().default([]),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, t => [
  index('idx_prompt_skills_kind_created').on(t.kind, t.createdAt.desc()),
])

export const pipelineRuns = pgTable('pipeline_runs', {
  id: uuid('id').defaultRandom().primaryKey(),
  conversationId: uuid('conversation_id')
    .notNull()
    .references(() => conversations.id, { onDelete: 'cascade' }),
  title: text('title').notNull().default('多阶段创作流水线'),
  status: text('status').$type<PipelineStatus>().notNull().default('drafting'),
  pickMode: text('pick_mode').$type<PipelinePickMode>().notNull().default('manual'),
  draftWorkflowId: text('draft_workflow_id').notNull(),
  draftCount: integer('draft_count').notNull().default(4),
  draftVars: jsonb('draft_vars').$type<Record<string, unknown>>().notNull().default({}),
  draftPromptIds: jsonb('draft_prompt_ids').$type<string[]>().notNull().default([]),
  candidates: jsonb('candidates').$type<PipelineDraftCandidateDto[]>().notNull().default([]),
  pickedPromptId: text('picked_prompt_id'),
  pickedArtifactIndex: integer('picked_artifact_index'),
  pickedAssetId: uuid('picked_asset_id'),
  pickedPath: text('picked_path'),
  refineConfig: jsonb('refine_config').$type<PipelineRefineConfigDto>().notNull().default({ mode: 'deterministic' }),
  refinePromptId: text('refine_prompt_id'),
  refineArtifacts: jsonb('refine_artifacts').$type<RunArtifact[]>().notNull().default([]),
  error: text('error'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
}, t => [
  index('idx_pipeline_runs_conversation_created').on(t.conversationId, t.createdAt.desc()),
])

export const memoryProposals = pgTable('memory_proposals', {
  id: uuid('id').defaultRandom().primaryKey(),
  conversationId: uuid('conversation_id')
    .notNull()
    .references(() => conversations.id, { onDelete: 'cascade' }),
  targetType: text('target_type').$type<MemoryProposalTargetType>().notNull(),
  status: text('status').$type<MemoryProposalStatus>().notNull().default('pending'),
  title: text('title').notNull(),
  rationale: text('rationale').notNull().default(''),
  payload: jsonb('payload').$type<MemoryProposalPayload>().notNull(),
  appliedResult: jsonb('applied_result').$type<MemoryProposalAppliedResult | null>(),
  error: text('error'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
}, t => [
  index('idx_memory_proposals_conversation_created').on(t.conversationId, t.createdAt.desc()),
])

export const backgroundJobs = pgTable('background_jobs', {
  id: uuid('id').defaultRandom().primaryKey(),
  kind: text('kind').notNull(),
  dedupeKey: text('dedupe_key'),
  status: text('status').$type<BackgroundJobStatus>().notNull().default('queued'),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
  priority: integer('priority').notNull().default(0),
  attempts: integer('attempts').notNull().default(0),
  maxAttempts: integer('max_attempts').notNull().default(3),
  runAfter: timestamp('run_after', { withTimezone: true }).defaultNow().notNull(),
  lockedBy: text('locked_by'),
  lockedAt: timestamp('locked_at', { withTimezone: true }),
  leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
  lastError: text('last_error'),
  result: jsonb('result').$type<Record<string, unknown> | null>(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
}, t => [
  uniqueIndex('idx_bg_jobs_queued_dedupe')
    .on(t.dedupeKey)
    .where(sql`${t.dedupeKey} IS NOT NULL AND ${t.status} = 'queued'`),
  index('idx_bg_jobs_claim_queued')
    .on(t.priority.desc(), t.createdAt, t.runAfter)
    .where(sql`${t.status} = 'queued'`),
  index('idx_bg_jobs_lease')
    .on(t.status, t.leaseExpiresAt)
    .where(sql`${t.status} = 'running'`),
])
