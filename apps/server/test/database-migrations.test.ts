import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { sql } from 'drizzle-orm'
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres'
import { drizzle } from 'drizzle-orm/pglite'
import type pg from 'pg'
import { resolveMigrationsDir, runAtelierMigrations } from '../src/database/migrations.js'
import * as schema from '../src/database/schema.js'

const EXPECTED_TABLES = [
  'app_settings',
  'assets',
  'background_jobs',
  'conversations',
  'generation_runs',
  'material_collections',
  'material_entries',
  'memory_proposals',
  'messages',
  'pipeline_runs',
  'prompt_skills',
  'rag_chunks',
]

function makeMigrationsCopyWith0001(sqlContent: string): string {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-drizzle-test-'))
  fs.cpSync(resolveMigrationsDir(), tempDir, { recursive: true })
  const journalPath = path.join(tempDir, 'meta', '_journal.json')
  const journal = JSON.parse(fs.readFileSync(journalPath, 'utf8')) as {
    version: string
    dialect: string
    entries: Array<{ idx: number; version: string; when: number; tag: string; breakpoints: boolean }>
  }
  const nextWhen = (journal.entries[journal.entries.length - 1]?.when ?? Date.now()) + 1000
  journal.entries.push({
    idx: journal.entries.length,
    version: '7',
    when: nextWhen,
    tag: '0001_test_forward',
    breakpoints: true,
  })
  fs.writeFileSync(journalPath, JSON.stringify(journal, null, 2), 'utf8')
  fs.writeFileSync(path.join(tempDir, '0001_test_forward.sql'), sqlContent, 'utf8')
  return tempDir
}

test('fresh PGlite database applies Drizzle 0000 baseline, enforces partial unique index, and is idempotent', async () => {
  const client = new PGlite()
  await client.waitReady
  const db = drizzle(client, { schema })

  try {
    const first = await runAtelierMigrations({ db, driver: 'pglite' })
    assert.equal(first.adoptedLegacyBaseline, false)

    const tablesRes = await db.execute<{ tablename: string }>(sql`
      SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename
    `)
    assert.deepEqual(tablesRes.rows.map(r => r.tablename), EXPECTED_TABLES)

    const migRes = await db.execute<{ cnt: number }>(sql`
      SELECT count(*)::int AS cnt FROM drizzle.__drizzle_migrations
    `)
    assert.equal(migRes.rows[0]?.cnt, 1)

    // Verify partial unique index idx_bg_jobs_queued_dedupe works
    await db.insert(schema.backgroundJobs).values({
      kind: 'rag_sync',
      dedupeKey: 'rag_sync:personal',
      status: 'queued',
    })
    await assert.rejects(
      () => db.insert(schema.backgroundJobs).values({
        kind: 'rag_sync',
        dedupeKey: 'rag_sync:personal',
        status: 'queued',
      }),
      (err: unknown) => /idx_bg_jobs_queued_dedupe|duplicate key/i.test(String((err as { cause?: unknown })?.cause ?? err)),
    )

    // Re-running migrations is a safe no-op
    const second = await runAtelierMigrations({ db, driver: 'pglite' })
    assert.equal(second.adoptedLegacyBaseline, false)
    const migRes2 = await db.execute<{ cnt: number }>(sql`
      SELECT count(*)::int AS cnt FROM drizzle.__drizzle_migrations
    `)
    assert.equal(migRes2.rows[0]?.cnt, 1)
  } finally {
    await client.close()
  }
})

test('legacy pre-P2-B database (including empty __drizzle_migrations table) adopts 0000 and jumps directly to 0001', async () => {
  const client = new PGlite()
  await client.waitReady
  const db = drizzle(client, { schema })
  const tempMigrationsDir = makeMigrationsCopyWith0001(
    'ALTER TABLE "conversations" ADD COLUMN "test_mig_flag" boolean DEFAULT false NOT NULL;',
  )

  try {
    // Seed a legacy M3-era DB + empty drizzle.__drizzle_migrations table (simulating interrupted init)
    await client.exec(`
      CREATE SCHEMA IF NOT EXISTS drizzle;
      CREATE TABLE drizzle.__drizzle_migrations (
        id SERIAL PRIMARY KEY,
        hash text NOT NULL,
        created_at bigint
      );
      CREATE TABLE conversations (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        title text NOT NULL DEFAULT '新画室对话',
        provider text NOT NULL DEFAULT 'deepseek',
        model text NOT NULL DEFAULT 'deepseek-chat',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO conversations (id, title, provider, model)
      VALUES ('11111111-1111-4111-8111-111111111111', '历史会话', 'deepseek', 'deepseek-chat');
    `)

    const res = await runAtelierMigrations({
      db,
      driver: 'pglite',
      migrationsFolder: tempMigrationsDir,
    })
    assert.equal(res.adoptedLegacyBaseline, true)

    const convRows = await db.select().from(schema.conversations)
    assert.equal(convRows.length, 1)
    assert.equal(convRows[0]?.title, '历史会话')
    assert.equal(convRows[0]?.thinkingLevel, 'auto')

    const flagRes = await db.execute<{ test_mig_flag: boolean }>(sql`
      SELECT test_mig_flag FROM conversations WHERE id = '11111111-1111-4111-8111-111111111111'
    `)
    assert.equal(flagRes.rows[0]?.test_mig_flag, false)

    const migRes = await db.execute<{ cnt: number }>(sql`
      SELECT count(*)::int AS cnt FROM drizzle.__drizzle_migrations
    `)
    assert.equal(migRes.rows[0]?.cnt, 2)
  } finally {
    await client.close()
    fs.rmSync(tempMigrationsDir, { recursive: true, force: true })
  }
})

test('failing multi-statement 0001 migration rolls back atomically without recording migration', async () => {
  const client = new PGlite()
  await client.waitReady
  const db = drizzle(client, { schema })
  const brokenDir = makeMigrationsCopyWith0001(
    'ALTER TABLE "conversations" ADD COLUMN "should_rollback_col" text;\n--> statement-breakpoint\nSELECT 1 / 0;',
  )

  try {
    await runAtelierMigrations({ db, driver: 'pglite' })
    await assert.rejects(() => runAtelierMigrations({ db, driver: 'pglite', migrationsFolder: brokenDir }))

    const colRes = await db.execute<{ cnt: number }>(sql`
      SELECT count(*)::int AS cnt
      FROM information_schema.columns
      WHERE table_name = 'conversations' AND column_name = 'should_rollback_col'
    `)
    assert.equal(colRes.rows[0]?.cnt, 0)

    const migRes = await db.execute<{ cnt: number }>(sql`
      SELECT count(*)::int AS cnt FROM drizzle.__drizzle_migrations
    `)
    assert.equal(migRes.rows[0]?.cnt, 1)
  } finally {
    await client.close()
    fs.rmSync(brokenDir, { recursive: true, force: true })
  }
})

test('postgres driver pins advisory lock, migrations, afterMigrate, and unlock to a single checked-out PoolClient', async () => {
  const pglite = new PGlite()
  await pglite.waitReady

  let connectCalls = 0
  let releaseArg: unknown = 'not-released'
  const clientOps: string[] = []

  const fakeClient = {
    async query(textOrConfig: string | { text: string; values?: unknown[] }, params?: unknown[]) {
      const sqlText = typeof textOrConfig === 'string' ? textOrConfig : textOrConfig.text
      const values = params ?? (typeof textOrConfig === 'object' ? textOrConfig.values : undefined)
      if (sqlText.includes('pg_advisory_lock')) {
        clientOps.push('lock')
        return { rows: [{ pg_advisory_lock: '' }], rowCount: 1 }
      }
      if (sqlText.includes('pg_advisory_unlock')) {
        clientOps.push('unlock')
        return { rows: [{ pg_advisory_unlock: true }], rowCount: 1 }
      }
      clientOps.push('query')
      const res = await pglite.query(sqlText, values)
      return { rows: res.rows, rowCount: res.rows.length, fields: res.fields }
    },
    release(err?: Error | boolean) {
      releaseArg = err
      clientOps.push('release')
    },
  }

  const fakePool = {
    async connect() {
      connectCalls += 1
      return fakeClient as unknown as pg.PoolClient
    },
    async query() {
      throw new Error('pool.query must NOT be called directly during pinned postgres migration')
    },
  }

  try {
    const pgDb = drizzlePg(fakePool as unknown as pg.Pool, { schema })
    let afterMigrateRan = false
    const res = await runAtelierMigrations({
      db: pgDb,
      driver: 'postgres',
      pool: fakePool,
      afterMigrate: async execSql => {
        afterMigrateRan = true
        await execSql('SELECT 1')
      },
    })
    assert.equal(res.adoptedLegacyBaseline, false)
    assert.equal(afterMigrateRan, true)
    assert.equal(connectCalls, 1)
    assert.equal(clientOps[0], 'lock')
    assert.equal(clientOps[clientOps.length - 2], 'unlock')
    assert.equal(clientOps[clientOps.length - 1], 'release')
    assert.equal(releaseArg, false)
  } finally {
    await pglite.close()
  }
})
