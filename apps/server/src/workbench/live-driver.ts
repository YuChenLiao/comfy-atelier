import type { WorkbenchDriver } from 'agent-comfyui-workbench-core/driver'
import { markInterrupted, stopWatcher } from 'agent-comfyui-workbench-core/run'
import type { RunRegistry } from 'agent-comfyui-workbench-core/run'

const MAX_TASK_DRIVERS = 200

function promptIdOf(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined
  const raw = (error as { promptId?: unknown }).promptId
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : undefined
}

export interface LiveWorkbenchDriverController {
  driver: WorkbenchDriver
  setDriver: (next: WorkbenchDriver) => void
  isPerTaskPrompt: (promptId: string) => boolean
}

/**
 * Delegating proxy over a swappable `WorkbenchDriver`.
 *
 * - Routes `poll` / `cancel` / `interrupt` for in-flight `promptId`s back to
 *   the originating driver via a bounded `taskDrivers` map so hot-switching
 *   compute never strands or misroutes active runs.
 * - Always delegates `assets` and `materials` to `baseDriver` so local
 *   delegates (`personal`, `tags`, `assets`) and `MaterialsService` hooks stay
 *   intact across switches.
 * - Defaults `progressStream` inside `runs.poll` when omitted so background
 *   watchers (which do not forward `progressStream`) still stream WS previews.
 */
export function createLiveWorkbenchDriver(opts: {
  initialDriver: WorkbenchDriver
  baseDriver: WorkbenchDriver
  runs: RunRegistry
  isProgressStreamEnabled: () => boolean
}): LiveWorkbenchDriverController {
  const { baseDriver, runs, isProgressStreamEnabled } = opts
  const driverRef: { current: WorkbenchDriver } = { current: opts.initialDriver }
  const taskDrivers = new Map<string, WorkbenchDriver>()

  const rememberTaskDriver = (promptId: string, drv: WorkbenchDriver): void => {
    if (!promptId) return
    if (taskDrivers.has(promptId)) taskDrivers.delete(promptId)
    if (taskDrivers.size >= MAX_TASK_DRIVERS) {
      let evictKey: string | undefined
      for (const key of taskDrivers.keys()) {
        const st = runs.get(key)?.state
        if (st !== 'queued' && st !== 'running') {
          evictKey = key
          break
        }
      }
      if (evictKey === undefined) evictKey = taskDrivers.keys().next().value
      if (evictKey !== undefined) taskDrivers.delete(evictKey)
    }
    taskDrivers.set(promptId, drv)
  }

  const liveRuns: WorkbenchDriver['runs'] = {
    list: filter => driverRef.current.runs.list(filter),
    get: promptId => driverRef.current.runs.get(promptId),
    activeCount: () => driverRef.current.runs.activeCount(),
    preview: promptId => driverRef.current.runs.preview(promptId),
    submit: async input => {
      const target = driverRef.current
      try {
        const outcome = await target.runs.submit(input)
        rememberTaskDriver(outcome.promptId, target)
        return outcome
      } catch (error) {
        const failedId = promptIdOf(error)
        if (failedId !== undefined) rememberTaskDriver(failedId, target)
        throw error
      }
    },
    poll: async (promptId, pollOpts) => {
      const target = taskDrivers.get(promptId) ?? driverRef.current
      if (target.runs.poll === undefined) {
        throw new Error('当前驱动未实现 runs.poll 续查能力。')
      }
      return await target.runs.poll(promptId, {
        ...pollOpts,
        progressStream: pollOpts?.progressStream ?? isProgressStreamEnabled(),
      })
    },
    cancel: async promptId => {
      const target = taskDrivers.get(promptId) ?? driverRef.current
      return target.runs.cancel !== undefined
        ? await target.runs.cancel(promptId)
        : await target.runs.interrupt()
    },
    recordSubmit: (promptId, workflowId, batchId, callId) => {
      rememberTaskDriver(promptId, driverRef.current)
      driverRef.current.runs.recordSubmit(promptId, workflowId, batchId, callId)
    },
    recordUpdate: (promptId, patch) => driverRef.current.runs.recordUpdate(promptId, patch),
    recordUpsert: (promptId, workflowId, patch, options) => {
      const target = driverRef.current.runs
      if (target.recordUpsert !== undefined) return target.recordUpsert(promptId, workflowId, patch, options)
      if (target.get(promptId) !== undefined) {
        target.recordUpdate(promptId, patch)
        return true
      }
      target.recordSubmit(promptId, workflowId)
      target.recordUpdate(promptId, patch)
      return true
    },
    interrupt: async () => {
      const active = runs.list({ limit: 200 }).filter(r => r.state === 'queued' || r.state === 'running')
      if (active.length === 0) return await driverRef.current.runs.interrupt()
      const groups = new Map<WorkbenchDriver, typeof active>()
      for (const row of active) {
        const target = taskDrivers.get(row.promptId) ?? driverRef.current
        const list = groups.get(target)
        if (list !== undefined) list.push(row)
        else groups.set(target, [row])
      }
      const results: boolean[] = []
      for (const [target, rows] of groups) {
        if (!target.capabilities.objectInfo) {
          const perTask = await Promise.all(rows.map(async row => {
            const ok = target.runs.cancel !== undefined
              ? await target.runs.cancel(row.promptId)
              : await target.runs.interrupt()
            if (ok) {
              markInterrupted(row.promptId)
              stopWatcher(row.promptId, { cancelled: true })
            }
            return ok
          }))
          results.push(perTask.some(Boolean))
        } else {
          const ok = await target.runs.interrupt()
          if (ok) {
            for (const row of rows) {
              if (row.state !== 'running') continue
              markInterrupted(row.promptId)
              runs.update(row.promptId, {
                state: 'cancelled',
                finishedAt: Date.now(),
                queuePosition: undefined,
                progress: undefined,
                error: { code: 'execution_interrupted', message: '任务已被用户手动中断。' },
              })
              stopWatcher(row.promptId, { cancelled: true })
            }
          }
          results.push(ok)
        }
      }
      return results.some(Boolean)
    },
    free: () => driverRef.current.runs.free(),
    assertWritable: (dir, sessionDir) => driverRef.current.runs.assertWritable(dir, sessionDir),
    resolveOutputDir: sessionDir => driverRef.current.runs.resolveOutputDir(sessionDir),
  }

  const liveDriver: WorkbenchDriver = {
    get mode() { return driverRef.current.mode },
    get capabilities() { return driverRef.current.capabilities },
    get workflows() { return driverRef.current.workflows },
    runs: liveRuns,
    get assets() { return baseDriver.assets },
    get materials() { return baseDriver.materials },
    get nodes() { return driverRef.current.nodes },
  }

  return {
    driver: liveDriver,
    setDriver: next => {
      driverRef.current = next
    },
    isPerTaskPrompt: promptId => !(taskDrivers.get(promptId) ?? driverRef.current).capabilities.objectInfo,
  }
}
