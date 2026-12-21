import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

function foldCase(p: string): string {
  return process.platform === 'win32' ? p.toLowerCase() : p
}

/**
 * Checks whether `target` is equal to or strictly inside `root`, using
 * `path.relative` with Windows case-folding.
 */
export function isWithinRoot(root: string, target: string): boolean {
  const rel = path.relative(foldCase(path.resolve(root)), foldCase(path.resolve(target)))
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
}

/**
 * Resolves `candidate` under `root` and verifies via `fs.realpathSync.native`
 * that neither path traversal nor symlinks escape `root`.
 *
 * When `allowMissingLeaf` is true (for not-yet-created write targets), walks up
 * to the nearest existing ancestor to validate symlinks.
 */
export function resolveRealPathWithinRoot(
  root: string,
  candidate: string,
  opts?: { allowMissingLeaf?: boolean },
): string | null {
  let realRoot: string
  try {
    realRoot = fs.realpathSync.native(path.resolve(root))
  } catch {
    return null
  }
  const absCandidate = path.resolve(root, candidate)
  try {
    const realTarget = fs.realpathSync.native(absCandidate)
    return isWithinRoot(realRoot, realTarget) ? realTarget : null
  } catch {
    if (!opts?.allowMissingLeaf) return null
    const tail: string[] = []
    let cur = absCandidate
    for (let depth = 0; depth < 64; depth += 1) {
      const parent = path.dirname(cur)
      if (parent === cur) return null
      tail.push(path.basename(cur))
      cur = parent
      try {
        const realAncestor = fs.realpathSync.native(cur)
        tail.reverse()
        const joined = path.join(realAncestor, ...tail)
        return isWithinRoot(realRoot, joined) ? joined : null
      } catch {
        // continue walking upward
      }
    }
    return null
  }
}

/**
 * Atomically writes `data` to `filePath` via a collision-free temporary file,
 * cleaning up any leftover `.tmp-*` file if the write or rename fails.
 */
export function writeFileAtomic(
  filePath: string,
  data: string | Buffer,
  opts?: { mode?: number },
): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const tmpPath = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`
  try {
    if (typeof data === 'string') {
      fs.writeFileSync(tmpPath, data, { encoding: 'utf8', ...(opts?.mode !== undefined ? { mode: opts.mode } : {}) })
    } else {
      fs.writeFileSync(tmpPath, data, opts?.mode !== undefined ? { mode: opts.mode } : undefined)
    }
    fs.renameSync(tmpPath, filePath)
    if (opts?.mode !== undefined && process.platform !== 'win32') {
      try {
        fs.chmodSync(filePath, opts.mode)
      } catch {
        // ignore chmod errors on unsupported filesystems
      }
    }
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath)
    } catch {
      // ignore cleanup failure
    }
    throw err
  }
}

/** Safely reads and parses a JSON object file, returning `{}` on missing/invalid JSON. */
export function readJsonObjectSafe(filePath: string): Record<string, unknown> {
  try {
    if (!fs.existsSync(filePath)) return {}
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? { ...(parsed as Record<string, unknown>) }
      : {}
  } catch {
    return {}
  }
}
