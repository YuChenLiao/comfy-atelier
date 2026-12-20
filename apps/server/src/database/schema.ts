import {
  bigint,
  bigserial,
  boolean,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core'
import type { AssetKind, LlmProviderId, MaterialMediaDto, MaterialRole, MessagePart, MessageRole, RunArtifact, RunState } from '@atelier/shared'

export const conversations = pgTable('conversations', {
  id: uuid('id').defaultRandom().primaryKey(),
  title: text('title').notNull().default('新画室对话'),
  provider: text('provider').$type<LlmProviderId>().notNull().default('deepseek'),
  model: text('model').notNull().default('deepseek-chat'),
  enabledToolGroups: jsonb('enabled_tool_groups').$type<string[]>().notNull().default([]),
  compactBeforeSeq: bigint('compact_before_seq', { mode: 'number' }).notNull().default(0),
  contextEpoch: integer('context_epoch').notNull().default(0),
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
  } | null>(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
})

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
  submittedAt: timestamp('submitted_at', { withTimezone: true }).defaultNow().notNull(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
})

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
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
})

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
})

export const materialCollections = pgTable('material_collections', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  description: text('description'),
  palette: text('palette'),
  refs: jsonb('refs').$type<string[]>().notNull().default([]),
  prompt: text('prompt'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})
