import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  isFetchForbiddenPort,
  startMockComfyServer,
  startMockLlmServer,
  type MockComfyServer,
  type MockLlmServer,
} from './mock-servers.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '..', '..')

const E2E_WORKFLOW_GRAPH = {
  '1': {
    class_type: 'CheckpointLoaderSimple',
    inputs: { ckpt_name: 'e2e-base.safetensors' },
  },
  '2': {
    class_type: 'CLIPTextEncode',
    inputs: { text: 'masterpiece, landscape', clip: ['1', 1] },
  },
  '3': {
    class_type: 'CLIPTextEncode',
    inputs: { text: 'lowres, blurry', clip: ['1', 1] },
  },
  '4': {
    class_type: 'EmptyLatentImage',
    inputs: { width: 512, height: 512, batch_size: 1 },
  },
  '5': {
    class_type: 'KSampler',
    inputs: {
      seed: 42,
      steps: 20,
      cfg: 7,
      sampler_name: 'euler',
      scheduler: 'normal',
      denoise: 1,
      model: ['1', 0],
      positive: ['2', 0],
      negative: ['3', 0],
      latent_image: ['4', 0],
    },
  },
  '6': {
    class_type: 'VAEDecode',
    inputs: { samples: ['5', 0], vae: ['1', 2] },
  },
  '7': {
    class_type: 'SaveImage',
    inputs: { filename_prefix: 'e2e', images: ['6', 0] },
  },
}

async function allocateFreePort(): Promise<number> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const port = await new Promise<number>((resolve, reject) => {
      const srv = net.createServer()
      srv.once('error', reject)
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address()
        const picked = addr && typeof addr === 'object' ? addr.port : 0
        srv.close(err => (err ? reject(err) : resolve(picked)))
      })
    })
    if (port > 0 && !isFetchForbiddenPort(port)) return port
  }
  throw new Error('Failed to allocate a free fetch-safe port for Atelier server')
}

function isChildAlive(child: ChildProcess): boolean {
  return child.exitCode === null && child.signalCode === null
}

async function waitForExitOrTimeout(child: ChildProcess, ms: number): Promise<void> {
  if (!isChildAlive(child)) return
  await new Promise<void>(resolve => {
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.removeListener('exit', finish)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    timer.unref?.()
    child.once('exit', finish)
  })
}

async function terminateChild(child: ChildProcess): Promise<void> {
  if (!isChildAlive(child)) return
  try {
    child.kill('SIGTERM')
  } catch {
    return
  }
  await waitForExitOrTimeout(child, 5000)
  if (!isChildAlive(child)) return
  try {
    child.kill('SIGKILL')
  } catch {
    return
  }
  await waitForExitOrTimeout(child, 2000)
}

async function removeTempDirBestEffort(dir: string): Promise<void> {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
      return
    } catch {
      await new Promise(resolve => setTimeout(resolve, 150))
    }
  }
}

async function waitForServerReady(
  url: string,
  child: ChildProcess,
  getLogs: () => string,
  timeoutMs = 25_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let exitInfo: string | null = null
  const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
    exitInfo = `code=${code}, signal=${signal}`
  }
  child.once('exit', onExit)

  try {
    while (Date.now() < deadline) {
      if (exitInfo) {
        throw new Error(`Atelier server exited prematurely (${exitInfo}).\nLogs:\n${getLogs()}`)
      }
      try {
        const res = await fetch(`${url}/api/settings`, { signal: AbortSignal.timeout(1500) })
        if (res.ok) return
      } catch {
        // Server still booting
      }
      await new Promise(resolve => setTimeout(resolve, 150))
    }
    throw new Error(`Atelier server did not become ready within ${timeoutMs}ms.\nLogs:\n${getLogs()}`)
  } finally {
    child.removeListener('exit', onExit)
  }
}

export interface AtelierE2EHarness {
  baseUrl: string
  mockLlm: MockLlmServer
  mockComfy: MockComfyServer
  tempDir: string
  getServerLogs: () => string
  close: () => Promise<void>
}

export async function startAtelierHarness(): Promise<AtelierE2EHarness> {
  const serverEntry = path.join(repoRoot, 'apps', 'server', 'dist', 'main.js')
  const webIndex = path.join(repoRoot, 'apps', 'web', 'dist', 'index.html')
  if (!fs.existsSync(serverEntry) || !fs.existsSync(webIndex)) {
    throw new Error(
      `Built production artifacts not found (${serverEntry} / ${webIndex}). Run "pnpm build" before "pnpm test:e2e".`,
    )
  }

  let mockComfy: MockComfyServer | null = null
  let mockLlm: MockLlmServer | null = null
  let tempDir: string | null = null
  let child: ChildProcess | null = null
  let onParentExit: (() => void) | null = null

  try {
    mockComfy = await startMockComfyServer()
    mockLlm = await startMockLlmServer()

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-e2e-'))
    const pluginDir = path.join(tempDir, 'plugin')
    const workflowsDir = path.join(pluginDir, 'workflows')
    const outputDir = path.join(pluginDir, 'output')
    const uploadsDir = path.join(pluginDir, 'uploads')
    const pgDataDir = path.join(tempDir, 'pgdata')

    fs.mkdirSync(workflowsDir, { recursive: true })
    fs.mkdirSync(outputDir, { recursive: true })
    fs.mkdirSync(uploadsDir, { recursive: true })

    fs.writeFileSync(
      path.join(pluginDir, 'config.json'),
      JSON.stringify(
        {
          baseUrl: mockComfy.url,
          workflowsDir,
          outputDir,
          uploadsDir,
          autoStart: false,
          autoDetect: false,
          progressStream: false,
          pollIntervalMs: 100,
          runWait: 'sync',
          strictVars: false,
        },
        null,
        2,
      ),
      'utf8',
    )
    fs.writeFileSync(
      path.join(workflowsDir, 'e2e-txt2img.json'),
      JSON.stringify(E2E_WORKFLOW_GRAPH, null, 2),
      'utf8',
    )

    const logs: string[] = []
    const pushLog = (prefix: string, chunk: Buffer | string): void => {
      const text = String(chunk)
      logs.push(`${prefix}${text}`)
      if (logs.length > 200) logs.splice(0, logs.length - 200)
    }
    const getServerLogs = (): string => logs.join('')

    let baseUrl = ''
    for (let attempt = 0; attempt < 3; attempt += 1) {
      logs.length = 0
      const serverPort = await allocateFreePort()
      baseUrl = `http://127.0.0.1:${serverPort}`

      const spawned = spawn(process.execPath, [serverEntry], {
        cwd: repoRoot,
        env: {
          ...process.env,
          NODE_ENV: 'production',
          PORT: String(serverPort),
          // Pin every runtime/cloud/embedding env var so Node 22+ process.loadEnvFile(.env)
          // and developer shell variables cannot leak into isolated E2E runs.
          DATABASE_URL: '',
          PGLITE_DATA_DIR: pgDataDir,
          CWB_PLUGIN_DIR: pluginDir,
          CWB_MODE: 'local',
          CWB_CLOUD_PROVIDER: '',
          CWB_CLOUD_ENDPOINT: '',
          CWB_CLOUD_API_KEY: '',
          CWB_CLOUD_PROFILE: '',
          DEEPSEEK_API_KEY: 'e2e-test-key',
          DEEPSEEK_BASE_URL: mockLlm.url,
          GEMINI_API_KEY: '',
          GEMINI_BASE_URL: '',
          DEFAULT_PROVIDER: 'deepseek',
          DEFAULT_MODEL: 'e2e-model',
          COMFYUI_BASE_URL: mockComfy.url,
          COMFYUI_URL: mockComfy.url,
          COMFYUI_PROGRESS_WS: '0',
          COMFYUI_RUN_WAIT: 'sync',
          ATELIER_RAG_AUTO_SYNC: '0',
          ATELIER_EMBEDDING_PROVIDER: 'lexical-only',
          ATELIER_EMBEDDING_MODEL: '',
          ATELIER_EMBEDDING_API_KEY: '',
          ATELIER_EMBEDDING_BASE_URL: '',
          HF_ENDPOINT: '',
          ATELIER_APPROVAL_MODE: 'expensive_only',
          ATELIER_SAMPLING_PRESET: 'auto',
          ATELIER_THINKING_LEVEL: 'auto',
          AUTO_CRITIQUE_RETRY: '0',
          REACTIVE_FOLLOWUP: 'off',
          ATELIER_ALLOWED_ORIGINS: '',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      child = spawned
      spawned.stdout?.on('data', chunk => pushLog('[stdout] ', chunk))
      spawned.stderr?.on('data', chunk => pushLog('[stderr] ', chunk))

      try {
        await waitForServerReady(baseUrl, spawned, getServerLogs)
        break
      } catch (err) {
        await terminateChild(spawned)
        child = null
        const isAddrInUse = /EADDRINUSE/i.test(getServerLogs())
        if (isAddrInUse && attempt < 2) {
          continue
        }
        throw err
      }
    }

    const activeChild = child!
    const activeComfy = mockComfy
    const activeLlm = mockLlm
    const activeTempDir = tempDir

    onParentExit = () => {
      if (isChildAlive(activeChild)) {
        try {
          activeChild.kill()
        } catch {
          // Best-effort cleanup on abnormal worker exit
        }
      }
    }
    process.once('exit', onParentExit)

    return {
      baseUrl,
      mockLlm: activeLlm,
      mockComfy: activeComfy,
      tempDir: activeTempDir,
      getServerLogs,
      async close() {
        if (onParentExit) {
          process.removeListener('exit', onParentExit)
          onParentExit = null
        }
        await terminateChild(activeChild)
        await Promise.allSettled([activeLlm.close(), activeComfy.close()])
        await removeTempDirBestEffort(activeTempDir)
      },
    }
  } catch (err) {
    if (onParentExit) {
      process.removeListener('exit', onParentExit)
    }
    if (child) {
      await terminateChild(child)
    }
    await Promise.allSettled([
      mockLlm ? mockLlm.close() : Promise.resolve(),
      mockComfy ? mockComfy.close() : Promise.resolve(),
    ])
    if (tempDir) {
      await removeTempDirBestEffort(tempDir)
    }
    throw err
  }
}
