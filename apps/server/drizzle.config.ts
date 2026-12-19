import { defineConfig } from 'drizzle-kit'

const databaseUrl = process.env.DATABASE_URL?.trim()

export default defineConfig(
  databaseUrl
    ? {
        schema: './src/database/schema.ts',
        out: './drizzle',
        dialect: 'postgresql',
        dbCredentials: { url: databaseUrl },
      }
    : {
        schema: './src/database/schema.ts',
        out: './drizzle',
        dialect: 'postgresql',
        driver: 'pglite',
        dbCredentials: { url: process.env.PGLITE_DATA_DIR || '../../data/pgdata' },
      },
)
