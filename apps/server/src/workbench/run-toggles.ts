import { readToggles } from 'agent-comfyui-workbench-core/foundation'
import type { CloudProfilesFile, TogglePatch, Toggles } from 'agent-comfyui-workbench-core/foundation'
import { readJsonObjectSafe, writeFileAtomic } from './fs-utils.js'

export function readRunToggles(filePath: string): Toggles {
  return readToggles(filePath)
}

/**
 * Atomically updates `<pluginDir>/settings.json`, preserving unknown keys and
 * respecting custom `CWB_PLUGIN_DIR` (unlike core's `writeToggles`, which
 * always targets `~/.dsh-comfyui-workbench/settings.json`).
 */
export function writeRunToggles(filePath: string, patch: TogglePatch): Toggles {
  const raw = readJsonObjectSafe(filePath)
  if (patch.progressStream === null) delete raw.progressStream
  else if (typeof patch.progressStream === 'boolean') raw.progressStream = patch.progressStream

  if (patch.runWait === null) delete raw.runWait
  else if (patch.runWait === 'async' || patch.runWait === 'sync') raw.runWait = patch.runWait

  if (patch.notifyMode === null) delete raw.notifyMode
  else if (patch.notifyMode === 'off' || patch.notifyMode === 'done-only' || patch.notifyMode === 'all') {
    raw.notifyMode = patch.notifyMode
  }

  writeFileAtomic(filePath, `${JSON.stringify(raw, null, 2)}\n`)
  return readToggles(filePath)
}

/**
 * Atomically persists `cloud-profiles.json` with a collision-free random tmp
 * suffix, cleanup on error, and 0600 permissions on POSIX.
 */
export function writeCloudProfilesAtomic(file: CloudProfilesFile, filePath: string): void {
  writeFileAtomic(filePath, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 })
}
