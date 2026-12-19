import {
  bigserial,
  boolean,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core'
import type { LlmProviderId, MessagePart, MessageRole, RunArtifact, RunState, ToolsetMode } from '@atelier/shared'

export const conversations = pgTable('conversations', {
  id: uuid('id').defaultRandom().primaryKey(),
  title: text('title').notNull().default('新画室对话'),
  provider: text('provider').$type<LlmProviderId>().notNull().default('deepseek'),
  model: text('model').notNull().default('deepseek-chat'),
  toolset: text('toolset').$type<ToolsetMode>().notNull().default('lite'),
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
