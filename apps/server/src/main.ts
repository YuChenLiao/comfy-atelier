import 'reflect-metadata'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Logger } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import { AppModule } from './app.module.js'
import { applyHttpSecurity } from './http-security.js'

// 加载根目录 .env（Node 22+ 原生 API，零 dotenv 依赖）
const here = path.dirname(fileURLToPath(import.meta.url))
const envPath = path.resolve(here, '..', '..', '..', '.env')
if (fs.existsSync(envPath) && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile(envPath)
}

async function bootstrap(): Promise<void> {
  const logger = new Logger('Bootstrap')
  const app = await NestFactory.create<NestExpressApplication>(AppModule)
  applyHttpSecurity(app)
  app.enableShutdownHooks()

  const port = Number.parseInt(process.env.PORT ?? '3300', 10) || 3300
  await app.listen(port, '127.0.0.1')
  logger.log(`Comfy Atelier Server listening on http://127.0.0.1:${port}`)
}

bootstrap().catch(err => {
  console.error('[comfy-atelier/server] fatal:', err)
  process.exit(1)
})
