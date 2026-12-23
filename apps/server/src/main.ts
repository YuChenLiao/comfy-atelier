import 'reflect-metadata'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Logger } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import { AppModule } from './app.module.js'
import { applyHttpSecurity } from './http-security.js'
import { applyStaticWeb, resolveWebDistDir } from './static-web.js'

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
  const webDist = resolveWebDistDir()
  const servingWeb = applyStaticWeb(app, webDist)
  app.enableShutdownHooks()

  let watchdogArmed = false
  const armShutdownWatchdog = (sig: NodeJS.Signals): void => {
    if (watchdogArmed) return
    watchdogArmed = true
    logger.log(`收到 ${sig} 信号，开始执行有序关机排空（最长等待 15s）…`)
    const timer = setTimeout(() => {
      logger.error('关机排空超过 15s 未完成，强制退出进程')
      process.exit(1)
    }, 15_000)
    timer.unref?.()
  }
  process.once('SIGINT', () => armShutdownWatchdog('SIGINT'))
  process.once('SIGTERM', () => armShutdownWatchdog('SIGTERM'))

  const port = Number.parseInt(process.env.PORT ?? '3300', 10) || 3300
  await app.listen(port, '127.0.0.1')
  logger.log(`Comfy Atelier Server listening on http://127.0.0.1:${port}`)
  if (servingWeb && webDist) {
    logger.log(`Serving production web UI from ${webDist} at http://127.0.0.1:${port}`)
  }
}

bootstrap().catch(err => {
  console.error('[comfy-atelier/server] fatal:', err)
  process.exit(1)
})
