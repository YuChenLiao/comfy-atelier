import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { ensureDir, readToggles } from 'agent-comfyui-workbench-core/foundation'
import type { CloudProfilesFile, TogglePatch, Toggles } from 'agent-comfyui-workbench-core/foundation'

function readRawJsonObject(filePath: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return { ...(parsed as Record<string, unknown>) }
  } catch {
    return {}
  }
}

export function readRunToggles(filePath: string): Toggles {
  return readToggles(filePath)
}

/**
 * Atomically updates `<pluginDir>/settings.json`, preserving unknown keys and
 * respecting custom `CWB_PLUGIN_DIR` (unlike core's `writeToggles`, which
 * always targets `~/.dsh-comfyui-workbench/settings.json`).
 */
export function writeRunToggles(filePath: string, patch: TogglePatch): Toggles {
  const raw = readRawJsonObject(filePath)
  if (patch.progressStream === null) delete raw.progressStream
  else if (typeof patch.progressStream === 'boolean') raw.progressStream = patch.progressStream

  if (patch.runWait === null) delete raw.runWait
  else if (patch.runWait === 'async' || patch.runWait === 'sync') raw.runWait = patch.runWait

  if (patch.notifyMode === null) delete raw.notifyMode
  else if (patch.notifyMode === 'off' || patch.notifyMode === 'done-only' || patch.notifyMode === 'all') {
    raw.notifyMode = patch.notifyMode
  }

  ensureDir(path.dirname(filePath))
  const tmpPath = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`
  fs.writeFileSync(tmpPath, `${JSON.stringify(raw, null, 2)}\n`, 'utf8')
  fs.renameSync(tmpPath, filePath)
  return readToggles(filePath)
}

/**
 * Atomically persists `cloud-profiles.json` with a collision-free random tmp
 * suffix and 0600 permissions on POSIX.
 */
export function writeCloudProfilesAtomic(file: CloudProfilesFile, filePath: string): void {
  ensureDir(path.dirname(filePath))
  const tmpPath = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`
  const body = `${JSON.stringify(file, null, 2)}\n`
  fs.writeFileSync(tmpPath, body, { encoding: 'utf8', mode: 0o600 })
  fs.renameSync(tmpPath, filePath)
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(filePath, 0o600)
    } catch {
      // ignore chmod errors on unsupported filesystems
    }
  }
}
