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
import { runAtelierMigrations } from './migrations.js'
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
    const db = drizzlePg(pool, { schema })
    await runAtelierMigrations({
      db,
      driver: 'postgres',
      pool,
      logger,
      afterMigrate: execSql => ensureRagExtensionDdl(execSql, { pgvector, pgTrgm }, logger),
    })
    logger.log(`已连接外部 PostgreSQL（pgvector=${pgvector}, pg_trgm=${pgTrgm}）`)
    return {
      db: db as unknown as AtelierDb,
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
  const db = drizzlePglite(client, { schema })
  await runAtelierMigrations({
    db,
    driver: 'pglite',
    logger,
    afterMigrate: execSql => ensureRagExtensionDdl(execSql, { pgvector, pgTrgm }, logger),
  })
  logger.log(`已启动内嵌 PGlite (PostgreSQL WASM)：${dataDir}（pgvector=${pgvector}, pg_trgm=${pgTrgm}）`)

  return {
    db,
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
