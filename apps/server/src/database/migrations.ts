import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Logger } from '@nestjs/common'
import { sql } from 'drizzle-orm'
import { readMigrationFiles } from 'drizzle-orm/migrator'
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres'
import { migrate as migratePg } from 'drizzle-orm/node-postgres/migrator'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import { migrate as migratePglite } from 'drizzle-orm/pglite/migrator'
import type { PgliteDatabase } from 'drizzle-orm/pglite'
import type pg from 'pg'
import * as schema from './schema.js'

const PG_MIGRATION_LOCK_KEY = 739104215

/**
 * Idempotent catch-up DDL statements run ONLY when adopting a legacy pre-P2-B database
 * (where `public.conversations` already exists but `drizzle.__drizzle_migrations`
 * is missing or empty). Brings older M1-M7 databases to exact `0000` baseline
 * parity before recording `0000` in `drizzle.__drizzle_migrations`.
 */
const LEGACY_BASELINE_CATCHUP_STATEMENTS: readonly string[] = [
  `ALTER TABLE conversations ADD COLUMN IF NOT EXISTS thinking_level text NOT NULL DEFAULT 'auto'`,
  `ALTER TABLE conversations ADD COLUMN IF NOT EXISTS mode_id text NOT NULL DEFAULT 'free'`,
  `ALTER TABLE conversations ADD COLUMN IF NOT EXISTS mode_snapshot jsonb`,
  `ALTER TABLE conversations ADD COLUMN IF NOT EXISTS enabled_tool_groups jsonb NOT NULL DEFAULT '[]'::jsonb`,
  `ALTER TABLE conversations ADD COLUMN IF NOT EXISTS compact_before_seq bigint NOT NULL DEFAULT 0`,
  `ALTER TABLE conversations ADD COLUMN IF NOT EXISTS context_epoch integer NOT NULL DEFAULT 0`,
  `ALTER TABLE conversations ADD COLUMN IF NOT EXISTS compact_summary jsonb`,
  `ALTER TABLE conversations ADD COLUMN IF NOT EXISTS pinned boolean NOT NULL DEFAULT false`,
  `CREATE TABLE IF NOT EXISTS messages (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    seq bigserial NOT NULL,
    conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role text NOT NULL,
    parts jsonb NOT NULL DEFAULT '[]'::jsonb,
    token_usage jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `ALTER TABLE messages ADD COLUMN IF NOT EXISTS seq bigserial NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_messages_conversation_created ON messages (conversation_id, created_at ASC)`,
  `CREATE INDEX IF NOT EXISTS idx_messages_conversation_seq ON messages (conversation_id, seq ASC)`,
  `CREATE TABLE IF NOT EXISTS generation_runs (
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
  )`,
  `ALTER TABLE generation_runs ADD COLUMN IF NOT EXISTS parent_prompt_id text`,
  `ALTER TABLE generation_runs ADD COLUMN IF NOT EXISTS parent_asset_id uuid`,
  `CREATE INDEX IF NOT EXISTS idx_runs_conversation_submitted ON generation_runs (conversation_id, submitted_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_runs_parent_prompt ON generation_runs (parent_prompt_id) WHERE parent_prompt_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_runs_parent_asset ON generation_runs (parent_asset_id) WHERE parent_asset_id IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS app_settings (
    key text PRIMARY KEY,
    value jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS assets (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    file_path text NOT NULL,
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
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT assets_file_path_unique UNIQUE (file_path)
  )`,
  `ALTER TABLE assets ADD COLUMN IF NOT EXISTS parent_prompt_id text`,
  `ALTER TABLE assets ADD COLUMN IF NOT EXISTS parent_asset_id uuid`,
  `CREATE INDEX IF NOT EXISTS idx_assets_active_created ON assets (trashed_at, created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_assets_favorite ON assets (favorite, created_at DESC) WHERE trashed_at IS NULL`,
  `CREATE INDEX IF NOT EXISTS idx_assets_workflow ON assets (workflow_id) WHERE trashed_at IS NULL`,
  `CREATE INDEX IF NOT EXISTS idx_assets_prompt_id ON assets (prompt_id)`,
  `CREATE INDEX IF NOT EXISTS idx_assets_parent_prompt ON assets (parent_prompt_id) WHERE parent_prompt_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_assets_parent_asset ON assets (parent_asset_id) WHERE parent_asset_id IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS material_entries (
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
  )`,
  `CREATE INDEX IF NOT EXISTS idx_material_entries_role_created ON material_entries (role, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS material_collections (
    id text PRIMARY KEY,
    name text NOT NULL,
    description text,
    palette text,
    refs jsonb NOT NULL DEFAULT '[]'::jsonb,
    prompt text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS idx_material_collections_created ON material_collections (created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS rag_chunks (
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
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_rag_chunks_source_uniq ON rag_chunks (source_type, source_id)`,
  `CREATE INDEX IF NOT EXISTS idx_rag_chunks_source_type ON rag_chunks (source_type)`,
  `CREATE INDEX IF NOT EXISTS idx_rag_chunks_pack ON rag_chunks (pack)`,
  `CREATE TABLE IF NOT EXISTS prompt_skills (
    id text PRIMARY KEY,
    kind text NOT NULL,
    name text NOT NULL,
    description text NOT NULL DEFAULT '',
    body text NOT NULL DEFAULT '',
    activation text NOT NULL DEFAULT 'on_demand',
    ref_docs jsonb NOT NULL DEFAULT '[]'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `ALTER TABLE prompt_skills ADD COLUMN IF NOT EXISTS ref_docs jsonb NOT NULL DEFAULT '[]'::jsonb`,
  `CREATE INDEX IF NOT EXISTS idx_prompt_skills_kind_created ON prompt_skills (kind, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS pipeline_runs (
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
  )`,
  `CREATE INDEX IF NOT EXISTS idx_pipeline_runs_conversation_created ON pipeline_runs (conversation_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS memory_proposals (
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
  )`,
  `CREATE INDEX IF NOT EXISTS idx_memory_proposals_conversation_created ON memory_proposals (conversation_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS background_jobs (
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
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_bg_jobs_queued_dedupe ON background_jobs (dedupe_key) WHERE dedupe_key IS NOT NULL AND status = 'queued'`,
  `CREATE INDEX IF NOT EXISTS idx_bg_jobs_claim_queued ON background_jobs (priority DESC, created_at ASC, run_after ASC) WHERE status = 'queued'`,
  `CREATE INDEX IF NOT EXISTS idx_bg_jobs_lease ON background_jobs (status, lease_expires_at) WHERE status = 'running'`,
]

export function resolveMigrationsDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const candidates = [
    path.resolve(here, '..', '..', 'drizzle'),
    path.resolve(here, '..', '..', '..', 'drizzle'),
  ]
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'meta', '_journal.json'))) {
      return dir
    }
  }
  throw new Error(`Drizzle migrations directory not found (checked: ${candidates.join(', ')})`)
}

export interface RunMigrationsOptions {
  db: PgliteDatabase<typeof schema> | NodePgDatabase<typeof schema>
  driver: 'pglite' | 'postgres'
  /** Optional explicit pg.Pool for session-pinned advisory locking on PostgreSQL. */
  pool?: Pick<pg.Pool, 'connect'>
  /** Optional post-migration DDL callback executed under the same advisory lock. */
  afterMigrate?: (execSql: (statement: string) => Promise<unknown>) => Promise<void>
  migrationsFolder?: string
  logger?: Logger
}

export interface RunMigrationsResult {
  adoptedLegacyBaseline: boolean
  migrationsFolder: string
}

async function adoptLegacyBaselineIfNeeded(
  db: PgliteDatabase<typeof schema>,
  migrationsFolder: string,
  logger?: Logger,
): Promise<boolean> {
  const probeRes = await db.execute<{ has_conv: boolean; has_mig: boolean }>(sql`
    SELECT
      to_regclass('public.conversations') IS NOT NULL AS has_conv,
      to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS has_mig
  `)
  const probe = probeRes.rows[0]
  if (!probe?.has_conv) {
    return false
  }
  if (probe.has_mig) {
    const countRes = await db.execute<{ cnt: number }>(sql`
      SELECT count(*)::int AS cnt FROM drizzle.__drizzle_migrations
    `)
    if ((countRes.rows[0]?.cnt ?? 0) > 0) {
      return false
    }
  }

  const migrations = readMigrationFiles({ migrationsFolder })
  const baseline = migrations[0]
  if (!baseline) {
    throw new Error(`No baseline migration found in ${migrationsFolder}`)
  }

  await db.transaction(async tx => {
    for (const stmt of LEGACY_BASELINE_CATCHUP_STATEMENTS) {
      await tx.execute(sql.raw(stmt))
    }
    await tx.execute(sql`CREATE SCHEMA IF NOT EXISTS drizzle`)
    await tx.execute(sql`
      CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (
        id SERIAL PRIMARY KEY,
        hash text NOT NULL,
        created_at bigint
      )
    `)
    await tx.execute(sql`
      INSERT INTO drizzle.__drizzle_migrations ("hash", "created_at")
      VALUES (${baseline.hash}, ${baseline.folderMillis})
    `)
  })

  logger?.log(`已将旧版数据库基线收编至 Drizzle 版本化迁移 (${baseline.folderMillis})`)
  return true
}

export async function runAtelierMigrations(opts: RunMigrationsOptions): Promise<RunMigrationsResult> {
  const migrationsFolder = opts.migrationsFolder ?? resolveMigrationsDir()

  if (opts.driver === 'postgres') {
    const pgDb = opts.db as NodePgDatabase<typeof schema>
    const rawPool = opts.pool ?? (pgDb as unknown as { $client?: pg.Pool | pg.PoolClient }).$client
    const isPool = Boolean(rawPool && 'connect' in rawPool && typeof rawPool.connect === 'function')
    const client = isPool
      ? await (rawPool as Pick<pg.Pool, 'connect'>).connect()
      : (rawPool as pg.PoolClient)
    let destroyOnRelease = false

    try {
      await client.query('SELECT pg_advisory_lock($1)', [PG_MIGRATION_LOCK_KEY])
      try {
        const pinnedDb = drizzlePg(client, { schema })
        const adoptedLegacyBaseline = await adoptLegacyBaselineIfNeeded(
          pinnedDb as unknown as PgliteDatabase<typeof schema>,
          migrationsFolder,
          opts.logger,
        )
        await migratePg(pinnedDb, { migrationsFolder })
        if (opts.afterMigrate) {
          await opts.afterMigrate(statement => client.query(statement))
        }
        return { adoptedLegacyBaseline, migrationsFolder }
      } finally {
        try {
          await client.query('SELECT pg_advisory_unlock($1)', [PG_MIGRATION_LOCK_KEY])
        } catch {
          destroyOnRelease = true
        }
      }
    } finally {
      if (isPool) {
        client.release(destroyOnRelease)
      }
    }
  }

  const pgliteDb = opts.db as PgliteDatabase<typeof schema>
  const adoptedLegacyBaseline = await adoptLegacyBaselineIfNeeded(pgliteDb, migrationsFolder, opts.logger)
  await migratePglite(pgliteDb, { migrationsFolder })
  if (opts.afterMigrate) {
    await opts.afterMigrate(statement => pgliteDb.execute(sql.raw(statement)))
  }
  return { adoptedLegacyBaseline, migrationsFolder }
}
