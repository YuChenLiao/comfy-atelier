import { Injectable } from '@nestjs/common'
import type { OnModuleDestroy } from '@nestjs/common'
import type { ActiveTurnInfo } from '@atelier/shared'

export interface AcquireTurnLockOptions {
  turnId?: string
  source?: 'user' | 'reactive' | 'pipeline'
  abortController?: AbortController
}

interface LockEntry {
  turnId?: string
  source?: 'user' | 'reactive' | 'pipeline'
  abortController?: AbortController
}

@Injectable()
export class ConversationTurnLock implements OnModuleDestroy {
  private readonly active = new Map<string, LockEntry>()
  private readonly releaseListeners = new Set<(conversationId: string) => void>()
  private readonly idleWaiters = new Set<() => void>()
  private shuttingDown = false

  isLocked(conversationId: string): boolean {
    return this.active.has(conversationId)
  }

  activeCount(): number {
    return this.active.size
  }

  getActiveTurn(conversationId: string): ActiveTurnInfo | null {
    const entry = this.active.get(conversationId)
    if (!entry?.turnId || !entry.source) return null
    return { turnId: entry.turnId, source: entry.source }
  }

  tryAcquire(conversationId: string, opts?: AcquireTurnLockOptions): (() => void) | null {
    if (this.shuttingDown || this.active.has(conversationId)) return null
    const entry: LockEntry = {
      ...(opts?.turnId ? { turnId: opts.turnId } : {}),
      ...(opts?.source ? { source: opts.source } : {}),
      ...(opts?.abortController ? { abortController: opts.abortController } : {}),
    }
    this.active.set(conversationId, entry)
    let released = false
    return () => {
      if (released) return
      released = true
      if (this.active.get(conversationId) === entry) {
        this.active.delete(conversationId)
        if (this.active.size === 0) {
          for (const resolve of [...this.idleWaiters]) resolve()
          this.idleWaiters.clear()
        }
        if (this.shuttingDown) return
        for (const listener of [...this.releaseListeners]) {
          try {
            listener(conversationId)
          } catch {
            // Listener failures must not break lock release.
          }
        }
      }
    }
  }

  abort(conversationId: string): boolean {
    const entry = this.active.get(conversationId)
    if (!entry?.abortController || entry.abortController.signal.aborted) return false
    entry.abortController.abort()
    return true
  }

  abortAll(): number {
    let count = 0
    for (const entry of this.active.values()) {
      if (entry.abortController && !entry.abortController.signal.aborted) {
        entry.abortController.abort()
        count += 1
      }
    }
    return count
  }

  waitForIdle(timeoutMs = 4000): Promise<void> {
    if (this.active.size === 0) return Promise.resolve()
    return new Promise(resolve => {
      let settled = false
      const finish = (): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.idleWaiters.delete(finish)
        resolve()
      }
      const timer = setTimeout(finish, timeoutMs)
      timer.unref?.()
      this.idleWaiters.add(finish)
    })
  }

  async onModuleDestroy(): Promise<void> {
    this.shuttingDown = true
    this.abortAll()
    await this.waitForIdle(4000)
  }

  onRelease(listener: (conversationId: string) => void): () => void {
    this.releaseListeners.add(listener)
    return () => {
      this.releaseListeners.delete(listener)
    }
  }
}
