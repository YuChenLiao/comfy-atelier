import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import type { OnModuleDestroy } from '@nestjs/common'
import { ConversationEventBus } from '../events/conversation-event-bus.service.js'
import { SettingsService } from '../settings/settings.service.js'
import { ConversationTurnLock } from './conversation-turn-lock.service.js'

const MAX_PENDING_PER_CONVERSATION = 20
const DEFAULT_DEBOUNCE_MS = 300

export type ReactiveTurnRunner = (conversationId: string, mergedNotice: string) => Promise<void>

interface QueueBucket {
  notices: string[]
  droppedCount: number
  timer?: ReturnType<typeof setTimeout>
}

@Injectable()
export class FollowupQueueService implements OnModuleDestroy {
  private readonly logger = new Logger('FollowupQueueService')
  private readonly buckets = new Map<string, QueueBucket>()
  private readonly unsubscribeRelease: () => void
  private runner: ReactiveTurnRunner | undefined
  private destroyed = false
  private debounceMs = DEFAULT_DEBOUNCE_MS

  constructor(
    @Inject(ConversationTurnLock) private readonly turnLock: ConversationTurnLock,
    @Optional() @Inject(SettingsService) private readonly settings?: SettingsService,
    @Optional() @Inject(ConversationEventBus) private readonly eventBus?: ConversationEventBus,
  ) {
    this.unsubscribeRelease = this.turnLock.onRelease(conversationId => {
      if (this.destroyed) return
      const bucket = this.buckets.get(conversationId)
      if (!bucket || bucket.notices.length === 0) return
      queueMicrotask(() => {
        if (!this.destroyed) this.scheduleDrain(conversationId, 0)
      })
    })
  }

  /** Exposed for deterministic unit tests. */
  setDebounceMs(ms: number): void {
    this.debounceMs = Math.max(0, ms)
  }

  registerRunner(runner: ReactiveTurnRunner): void {
    this.runner = runner
  }

  enqueue(conversationId: string, noticeText: string): void {
    if (this.destroyed) return
    const clean = noticeText.trim()
    if (!clean) return

    const mode = this.settings?.getReactiveFollowupSync() ?? 'done-only'
    if (mode === 'off') return

    let bucket = this.buckets.get(conversationId)
    if (!bucket) {
      bucket = { notices: [], droppedCount: 0 }
      this.buckets.set(conversationId, bucket)
    }

    if (bucket.notices.length >= MAX_PENDING_PER_CONVERSATION) {
      bucket.droppedCount += 1
    } else {
      bucket.notices.push(clean)
    }

    this.eventBus?.publish(conversationId, {
      type: 'followup_queued',
      conversationId,
      pendingCount: bucket.notices.length + bucket.droppedCount,
    })

    if (!this.turnLock.isLocked(conversationId)) {
      this.scheduleDrain(conversationId, this.debounceMs)
    }
  }

  discard(conversationId: string): void {
    const bucket = this.buckets.get(conversationId)
    if (!bucket) return
    if (bucket.timer !== undefined) {
      clearTimeout(bucket.timer)
      bucket.timer = undefined
    }
    this.buckets.delete(conversationId)
  }

  pendingCount(conversationId: string): number {
    const bucket = this.buckets.get(conversationId)
    if (!bucket) return 0
    return bucket.notices.length + bucket.droppedCount
  }

  private scheduleDrain(conversationId: string, delayMs: number): void {
    const bucket = this.buckets.get(conversationId)
    if (!bucket || bucket.notices.length === 0) return
    if (bucket.timer !== undefined) {
      clearTimeout(bucket.timer)
    }
    bucket.timer = setTimeout(() => {
      bucket.timer = undefined
      void this.tryDrain(conversationId)
    }, delayMs)
    bucket.timer.unref?.()
  }

  private async tryDrain(conversationId: string): Promise<void> {
    if (this.destroyed || !this.runner) return
    if (this.turnLock.isLocked(conversationId)) return

    const bucket = this.buckets.get(conversationId)
    if (!bucket || bucket.notices.length === 0) {
      this.buckets.delete(conversationId)
      return
    }

    const mode = this.settings?.getReactiveFollowupSync() ?? 'done-only'
    if (mode === 'off') {
      this.discard(conversationId)
      return
    }

    const items = bucket.notices.splice(0, bucket.notices.length)
    const dropped = bucket.droppedCount
    bucket.droppedCount = 0
    if (bucket.notices.length === 0 && bucket.timer === undefined) {
      this.buckets.delete(conversationId)
    }

    const merged = dropped > 0
      ? `${items.join('\n\n---\n\n')}\n\n（另有 ${dropped} 条后台通知已折叠）`
      : items.join('\n\n---\n\n')

    try {
      await this.runner(conversationId, merged)
    } catch (err) {
      this.logger.warn(
        `Reactive followup failed (${conversationId}): ${err instanceof Error ? err.message : String(err)}`,
      )
    }
  }

  onModuleDestroy(): void {
    this.destroyed = true
    this.unsubscribeRelease()
    for (const bucket of this.buckets.values()) {
      if (bucket.timer !== undefined) clearTimeout(bucket.timer)
    }
    this.buckets.clear()
  }
}
