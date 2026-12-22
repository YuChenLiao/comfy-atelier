import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Global, Inject, Logger, Module } from '@nestjs/common'
import type { OnApplicationShutdown } from '@nestjs/common'
import { PGlite } from '@electric-sql/pglite'
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm'
import { vector } from '@electric-sql/pglite-pgvector'
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite'
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres'
import type { PgliteDatabase } from 'drizzle-orm/pglite'
import pg from 'pg'
import * as schema from './schema.js'

export const DRIZZLE = Symbol('DRIZZLE_DB')
export const DB_META = Symbol('DB_META')

// NodePgDatabase 与 PgliteDatabase 在 PG 查询面上运行时完全一致；
// 统一收敛为单一 Drizzle PG 接口，避免 TS 联合类型丢失查询构建器重载。
export type AtelierDb = PgliteDatabase<typeof schema>

export interface DatabaseMeta {
  driver: 'pglite' | 'postgres'
  pgvector: boolean
  pgTrgm: boolean
  close: () => Promise<void>
}

const INIT_DDL = `
CREATE TABLE IF NOT EXISTS conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL DEFAULT '新画室对话',
  provider text NOT NULL DEFAULT 'deepseek',
  model text NOT NULL DEFAULT 'deepseek-chat',
  thinking_level text NOT NULL DEFAULT 'auto',
  mode_id text NOT NULL DEFAULT 'free',
  mode_snapshot jsonb,
  toolset text NOT NULL DEFAULT 'lite',
  enabled_tool_groups jsonb NOT NULL DEFAULT '[]'::jsonb,
  compact_before_seq bigint NOT NULL DEFAULT 0,
  context_epoch integer NOT NULL DEFAULT 0,
  compact_summary jsonb,
  pinned boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS thinking_level text NOT NULL DEFAULT 'auto';
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS mode_id text NOT NULL DEFAULT 'free';
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS mode_snapshot jsonb;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS enabled_tool_groups jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS compact_before_seq bigint NOT NULL DEFAULT 0;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS compact_summary jsonb;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS pinned boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigserial NOT NULL,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role text NOT NULL,
  parts jsonb NOT NULL DEFAULT '[]'::jsonb,
  token_usage jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE messages ADD COLUMN IF NOT EXISTS seq bigserial NOT NULL;
CREATE INDEX IF NOT EXISTS idx_messages_conversation_created
  ON messages (conversation_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_messages_conversation_seq
  ON messages (conversation_id, seq ASC);

CREATE TABLE IF NOT EXISTS generation_runs (
  prompt_id text PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  message_id uuid,
  tool_call_id text,
  workflow_id text NOT NULL DEFAULT '',
  workflow_hash text,
  state text NOT NULL DEFAULT 'queued',
  vars jsonb NOT NULL DEFAULT '{}'::jsonb,
  artifacts jsonb NOT NULL DEFAULT '[]'::jsonb,
  starred boolean NOT NULL DEFAULT false,
  error jsonb,
  parent_prompt_id text,
  parent_asset_id uuid,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
ALTER TABLE generation_runs ADD COLUMN IF NOT EXISTS parent_prompt_id text;
ALTER TABLE generation_runs ADD COLUMN IF NOT EXISTS parent_asset_id uuid;
CREATE INDEX IF NOT EXISTS idx_runs_conversation_submitted
  ON generation_runs (conversation_id, submitted_at DESC);
CREATE INDEX IF NOT EXISTS idx_runs_parent_prompt
  ON generation_runs (parent_prompt_id) WHERE parent_prompt_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_runs_parent_asset
  ON generation_runs (parent_asset_id) WHERE parent_asset_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS app_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_path text NOT NULL UNIQUE,
  file_name text NOT NULL,
  kind text NOT NULL DEFAULT 'image',
  mime text NOT NULL DEFAULT 'image/png',
  bytes integer,
  width integer,
  height integer,
  prompt_id text REFERENCES generation_runs(prompt_id) ON DELETE SET NULL,
  conversation_id uuid REFERENCES conversations(id) ON DELETE SET NULL,
  workflow_id text NOT NULL DEFAULT '',
  checkpoint text NOT NULL DEFAULT '',
  positive_prompt text NOT NULL DEFAULT '',
  negative_prompt text NOT NULL DEFAULT '',
  seed text NOT NULL DEFAULT '',
  vars jsonb NOT NULL DEFAULT '{}'::jsonb,
  favorite boolean NOT NULL DEFAULT false,
  trashed_at timestamptz,
  parent_prompt_id text,
  parent_asset_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE assets ADD COLUMN IF NOT EXISTS parent_prompt_id text;
ALTER TABLE assets ADD COLUMN IF NOT EXISTS parent_asset_id uuid;
CREATE INDEX IF NOT EXISTS idx_assets_active_created
  ON assets (trashed_at, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_assets_favorite
  ON assets (favorite, created_at DESC) WHERE trashed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_assets_workflow
  ON assets (workflow_id) WHERE trashed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_assets_prompt_id
  ON assets (prompt_id);
CREATE INDEX IF NOT EXISTS idx_assets_parent_prompt
  ON assets (parent_prompt_id) WHERE parent_prompt_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_assets_parent_asset
  ON assets (parent_asset_id) WHERE parent_asset_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS material_entries (
  id text PRIMARY KEY,
  role text NOT NULL DEFAULT 'character',
  name text NOT NULL,
  en text,
  subtitle text,
  description text,
  taxonomy jsonb NOT NULL DEFAULT '["默认分类"]'::jsonb,
  tags jsonb NOT NULL DEFAULT '[]'::jsonb,
  prompt text,
  negative_prompt text,
  adult boolean NOT NULL DEFAULT false,
  media jsonb NOT NULL DEFAULT '[]'::jsonb,
  extra jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_material_entries_role_created
  ON material_entries (role, created_at DESC);

CREATE TABLE IF NOT EXISTS material_collections (
  id text PRIMARY KEY,
  name text NOT NULL,
  description text,
  palette text,
  refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  prompt text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_material_collections_created
  ON material_collections (created_at DESC);

CREATE TABLE IF NOT EXISTS rag_chunks (
  id text PRIMARY KEY,
  source_type text NOT NULL,
  source_id text NOT NULL,
  pack text,
  title text NOT NULL,
  content text NOT NULL,
  search_text text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  content_hash text NOT NULL,
  embedding_model text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_rag_chunks_source_uniq
  ON rag_chunks (source_type, source_id);
CREATE INDEX IF NOT EXISTS idx_rag_chunks_source_type
  ON rag_chunks (source_type);
CREATE INDEX IF NOT EXISTS idx_rag_chunks_pack
  ON rag_chunks (pack);

CREATE TABLE IF NOT EXISTS prompt_skills (
  id text PRIMARY KEY,
  kind text NOT NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '',
  activation text NOT NULL DEFAULT 'on_demand',
  ref_docs jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE prompt_skills ADD COLUMN IF NOT EXISTS ref_docs jsonb NOT NULL DEFAULT '[]'::jsonb;
CREATE INDEX IF NOT EXISTS idx_prompt_skills_kind_created
  ON prompt_skills (kind, created_at DESC);

CREATE TABLE IF NOT EXISTS pipeline_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  title text NOT NULL DEFAULT '多阶段创作流水线',
  status text NOT NULL DEFAULT 'drafting',
  pick_mode text NOT NULL DEFAULT 'manual',
  draft_workflow_id text NOT NULL,
  draft_count integer NOT NULL DEFAULT 4,
  draft_vars jsonb NOT NULL DEFAULT '{}'::jsonb,
  draft_prompt_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  candidates jsonb NOT NULL DEFAULT '[]'::jsonb,
  picked_prompt_id text,
  picked_artifact_index integer,
  picked_asset_id uuid,
  picked_path text,
  refine_config jsonb NOT NULL DEFAULT '{"mode":"deterministic"}'::jsonb,
  refine_prompt_id text,
  refine_artifacts jsonb NOT NULL DEFAULT '[]'::jsonb,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_pipeline_runs_conversation_created
  ON pipeline_runs (conversation_id, created_at DESC);

CREATE TABLE IF NOT EXISTS memory_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  target_type text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  title text NOT NULL,
  rationale text NOT NULL DEFAULT '',
  payload jsonb NOT NULL,
  applied_result jsonb,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_memory_proposals_conversation_created
  ON memory_proposals (conversation_id, created_at DESC);

CREATE TABLE IF NOT EXISTS background_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL,
  dedupe_key text,
  status text NOT NULL DEFAULT 'queued',
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  priority integer NOT NULL DEFAULT 0,
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 3,
  run_after timestamptz NOT NULL DEFAULT now(),
  locked_by text,
  locked_at timestamptz,
  lease_expires_at timestamptz,
  last_error text,
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_bg_jobs_queued_dedupe
  ON background_jobs (dedupe_key) WHERE dedupe_key IS NOT NULL AND status = 'queued';
CREATE INDEX IF NOT EXISTS idx_bg_jobs_claim_queued
  ON background_jobs (priority DESC, created_at ASC, run_after ASC) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS idx_bg_jobs_lease
  ON background_jobs (status, lease_expires_at) WHERE status = 'running';
`

export async function ensureRagExtensionDdl(
  execSql: (statement: string) => Promise<unknown>,
  caps: { pgvector: boolean; pgTrgm: boolean },
  logger?: Logger,
): Promise<void> {
  if (caps.pgvector) {
    try {
      await execSql('ALTER TABLE rag_chunks ADD COLUMN IF NOT EXISTS embedding vector(768);')
      await execSql(
        'CREATE INDEX IF NOT EXISTS idx_rag_chunks_embedding_hnsw ON rag_chunks USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64);',
      )
    } catch (err) {
      logger?.warn(`rag_chunks pgvector 列/HNSW 索引初始化失败: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  if (caps.pgTrgm) {
    try {
      await execSql(
        'CREATE INDEX IF NOT EXISTS idx_rag_chunks_search_trgm ON rag_chunks USING gin (search_text gin_trgm_ops);',
      )
    } catch (err) {
      logger?.warn(`rag_chunks pg_trgm 索引初始化失败: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
}

function resolveRepoRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url))
  return path.resolve(here, '..', '..', '..', '..')
}

async function initDatabase(): Promise<{ db: AtelierDb; meta: DatabaseMeta }> {
  const logger = new Logger('DatabaseModule')
  const databaseUrl = process.env.DATABASE_URL?.trim()

  if (databaseUrl) {
    const pool = new pg.Pool({ connectionString: databaseUrl })
    let pgvector = false
    let pgTrgm = false
    try {
      await pool.query('CREATE EXTENSION IF NOT EXISTS vector;')
      pgvector = true
    } catch (err) {
      logger.warn(`pgvector 扩展未启用: ${err instanceof Error ? err.message : String(err)}`)
    }
    try {
      await pool.query('CREATE EXTENSION IF NOT EXISTS pg_trgm;')
      pgTrgm = true
    } catch (err) {
      logger.warn(`pg_trgm 扩展未启用: ${err instanceof Error ? err.message : String(err)}`)
    }
    await pool.query(INIT_DDL)
    await ensureRagExtensionDdl((s) => pool.query(s), { pgvector, pgTrgm }, logger)
    logger.log(`已连接外部 PostgreSQL（pgvector=${pgvector}, pg_trgm=${pgTrgm}）`)
    return {
      db: drizzlePg(pool, { schema }) as unknown as AtelierDb,
      meta: {
        driver: 'postgres',
        pgvector,
        pgTrgm,
        close: async () => { await pool.end() },
      },
    }
  }

  const rawDir = process.env.PGLITE_DATA_DIR?.trim()
  const dataDir = rawDir ? path.resolve(rawDir) : path.join(resolveRepoRoot(), 'data', 'pgdata')
  fs.mkdirSync(dataDir, { recursive: true })

  const client = new PGlite({
    dataDir,
    extensions: { vector, pg_trgm },
  })
  await client.waitReady

  let pgvector = false
  let pgTrgm = false
  try {
    await client.exec('CREATE EXTENSION IF NOT EXISTS vector;')
    pgvector = true
  } catch (err) {
    logger.warn(`PGlite 启用 vector 扩展失败: ${err instanceof Error ? err.message : String(err)}`)
  }
  try {
    await client.exec('CREATE EXTENSION IF NOT EXISTS pg_trgm;')
    pgTrgm = true
  } catch (err) {
    logger.warn(`PGlite 启用 pg_trgm 扩展失败: ${err instanceof Error ? err.message : String(err)}`)
  }
  await client.exec(INIT_DDL)
  await ensureRagExtensionDdl((s) => client.exec(s), { pgvector, pgTrgm }, logger)
  logger.log(`已启动内嵌 PGlite (PostgreSQL WASM)：${dataDir}（pgvector=${pgvector}, pg_trgm=${pgTrgm}）`)

  return {
    db: drizzlePglite(client, { schema }),
    meta: {
      driver: 'pglite',
      pgvector,
      pgTrgm,
      close: async () => { await client.close() },
    },
  }
}

const DB_BUNDLE = Symbol('DB_BUNDLE')

@Global()
@Module({
  providers: [
    {
      provide: DB_BUNDLE,
      useFactory: initDatabase,
    },
    {
      provide: DRIZZLE,
      useFactory: (bundle: { db: AtelierDb }) => bundle.db,
      inject: [DB_BUNDLE],
    },
    {
      provide: DB_META,
      useFactory: (bundle: { meta: DatabaseMeta }) => bundle.meta,
      inject: [DB_BUNDLE],
    },
  ],
  exports: [DRIZZLE, DB_META],
})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(@Inject(DB_META) private readonly meta: DatabaseMeta) {}

  async onApplicationShutdown(): Promise<void> {
    await this.meta.close()
  }
}
