import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common'
import type { BeforeApplicationShutdown } from '@nestjs/common'
import type {
  AskUserAnswerEntry,
  AtelierSseEvent,
  InteractionOutcome,
  InteractionResponsePayload,
  PendingInteractionDto,
} from '@atelier/shared'

const DEFAULT_INTERACTION_TIMEOUT_MS = 15 * 60 * 1000
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const MAX_ANSWER_ENTRIES = 16
const MAX_EDITED_ARGS_DEPTH = 12
const MAX_EDITED_ARGS_KEYS = 500

function sanitizePlainValue(val: unknown, depth: number, keyBudget: { left: number }): unknown {
  if (depth > MAX_EDITED_ARGS_DEPTH) {
    throw new BadRequestException('editedArgs 嵌套层级过深')
  }
  if (val === null || typeof val !== 'object') return val
  if (Array.isArray(val)) {
    return val.map(item => sanitizePlainValue(item, depth + 1, keyBudget))
  }
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(k)) continue
    keyBudget.left -= 1
    if (keyBudget.left < 0) {
      throw new BadRequestException('editedArgs 字段数量过多')
    }
    out[k] = sanitizePlainValue(v, depth + 1, keyBudget)
  }
  return out
}

export type InteractionGateOutcome =
  | { status: 'responded'; payload: InteractionResponsePayload }
  | { status: 'aborted' }
  | { status: 'timeout' }

interface PendingEntry {
  interaction: PendingInteractionDto
  emit: (event: AtelierSseEvent) => void
  resolve: (outcome: InteractionGateOutcome) => void
  timer: ReturnType<typeof setTimeout>
  cleanupAbort: () => void
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v)
}

function parseInteractionResponse(
  expectedKind: PendingInteractionDto['kind'],
  rawBody: unknown,
): { payload: InteractionResponsePayload; outcome: InteractionOutcome } {
  if (!isPlainObject(rawBody)) {
    throw new BadRequestException('交互响应体必须是 JSON 对象')
  }
  if (rawBody.kind !== expectedKind) {
    throw new BadRequestException(`交互响应类型不匹配：期望 ${expectedKind}`)
  }

  if (expectedKind === 'ask_user') {
    const cancelled = rawBody.cancelled === true
    if (rawBody.cancelled !== undefined && typeof rawBody.cancelled !== 'boolean') {
      throw new BadRequestException('字段 cancelled 必须是布尔值')
    }
    const answers = Object.create(null) as Record<string, AskUserAnswerEntry>
    if (!cancelled) {
      if (!isPlainObject(rawBody.answers)) {
        throw new BadRequestException('字段 answers 必须是对象')
      }
      const entries = Object.entries(rawBody.answers)
      if (entries.length > MAX_ANSWER_ENTRIES) {
        throw new BadRequestException(`答案条目不能超过 ${MAX_ANSWER_ENTRIES} 项`)
      }
      for (const [qId, val] of entries) {
        if (!qId || qId.length > 64 || FORBIDDEN_KEYS.has(qId) || !isPlainObject(val)) {
          throw new BadRequestException(`无效的问题答案条目：${qId}`)
        }
        const rawSel = val.selected
        if (rawSel !== undefined && !Array.isArray(rawSel)) {
          throw new BadRequestException(`答案 ${qId}.selected 必须是字符串数组`)
        }
        const selected = (Array.isArray(rawSel) ? rawSel : [])
          .filter((x): x is string => typeof x === 'string')
          .map(s => s.trim().slice(0, 200))
          .filter(Boolean)
          .slice(0, 20)
        if (val.customText !== undefined && typeof val.customText !== 'string') {
          throw new BadRequestException(`答案 ${qId}.customText 必须是字符串`)
        }
        const customText = typeof val.customText === 'string'
          ? val.customText.trim().slice(0, 500)
          : undefined
        answers[qId] = {
          selected,
          ...(customText ? { customText } : {}),
        }
      }
    }
    return {
      payload: { kind: 'ask_user', cancelled, answers },
      outcome: cancelled ? 'cancelled' : 'submitted',
    }
  }

  // kind === 'tool_approval'
  const decision = rawBody.decision
  if (decision !== 'approve' && decision !== 'reject') {
    throw new BadRequestException('字段 decision 必须是 approve 或 reject')
  }
  let editedArgs: Record<string, unknown> | undefined
  if (rawBody.editedArgs !== undefined) {
    if (!isPlainObject(rawBody.editedArgs)) {
      throw new BadRequestException('字段 editedArgs 必须是 JSON 对象')
    }
    editedArgs = sanitizePlainValue(rawBody.editedArgs, 0, { left: MAX_EDITED_ARGS_KEYS }) as Record<string, unknown>
  }
  if (rawBody.rememberForSession !== undefined && typeof rawBody.rememberForSession !== 'boolean') {
    throw new BadRequestException('字段 rememberForSession 必须是布尔值')
  }
  const rememberForSession = decision === 'approve' && rawBody.rememberForSession === true
  if (rawBody.reason !== undefined && typeof rawBody.reason !== 'string') {
    throw new BadRequestException('字段 reason 必须是字符串')
  }
  const reason = typeof rawBody.reason === 'string'
    ? rawBody.reason.trim().slice(0, 500)
    : undefined

  return {
    payload: {
      kind: 'tool_approval',
      decision,
      ...(rememberForSession ? { rememberForSession: true } : {}),
      ...(editedArgs ? { editedArgs } : {}),
      ...(reason ? { reason } : {}),
    },
    outcome: decision === 'approve' ? 'approved' : 'rejected',
  }
}

const MAX_SESSION_SCOPE_CONVS = 1000

@Injectable()
export class InteractionGateService implements BeforeApplicationShutdown {
  private readonly pendingById = new Map<string, PendingEntry>()
  private readonly pendingIdByConv = new Map<string, string>()
  private readonly sessionAllowedScopes = new Map<string, Set<string>>()

  grantSessionScope(conversationId: string, scopeKey: string): void {
    if (!conversationId || !scopeKey) return
    let set = this.sessionAllowedScopes.get(conversationId)
    if (set) {
      // Refresh LRU order
      this.sessionAllowedScopes.delete(conversationId)
      this.sessionAllowedScopes.set(conversationId, set)
    } else {
      set = new Set<string>()
      this.sessionAllowedScopes.set(conversationId, set)
      if (this.sessionAllowedScopes.size > MAX_SESSION_SCOPE_CONVS) {
        const oldestKey = this.sessionAllowedScopes.keys().next().value
        if (oldestKey !== undefined) this.sessionAllowedScopes.delete(oldestKey)
      }
    }
    set.add(scopeKey)
  }

  getSessionAllowedScopesSet(conversationId: string): ReadonlySet<string> | undefined {
    return this.sessionAllowedScopes.get(conversationId)
  }

  getSessionAllowedScopes(conversationId: string): string[] {
    return [...(this.sessionAllowedScopes.get(conversationId) ?? [])]
  }

  clearSessionScopes(conversationId: string): number {
    const existing = this.sessionAllowedScopes.get(conversationId)
    if (!existing) return 0
    const count = existing.size
    this.sessionAllowedScopes.delete(conversationId)
    return count
  }

  getPendingForConversation(conversationId: string): PendingInteractionDto | null {
    const id = this.pendingIdByConv.get(conversationId)
    if (!id) return null
    return this.pendingById.get(id)?.interaction ?? null
  }

  private settleEntry(
    interactionId: string,
    outcome: InteractionOutcome,
    gateOutcome: InteractionGateOutcome,
  ): boolean {
    const entry = this.pendingById.get(interactionId)
    if (!entry) return false
    this.pendingById.delete(interactionId)
    if (this.pendingIdByConv.get(entry.interaction.conversationId) === interactionId) {
      this.pendingIdByConv.delete(entry.interaction.conversationId)
    }
    clearTimeout(entry.timer)
    entry.cleanupAbort()
    try {
      entry.emit({
        type: 'interaction_resolved',
        conversationId: entry.interaction.conversationId,
        interactionId,
        outcome,
      })
    } catch {
      // ignore emit errors on closed streams
    }
    entry.resolve(gateOutcome)
    return true
  }

  requestInteraction(opts: {
    interaction: PendingInteractionDto
    signal: AbortSignal
    emit: (event: AtelierSseEvent) => void
    timeoutMs?: number
  }): Promise<InteractionGateOutcome> {
    const { interaction, signal, emit, timeoutMs = DEFAULT_INTERACTION_TIMEOUT_MS } = opts
    if (signal.aborted || !interaction.id || !interaction.conversationId) {
      return Promise.resolve({ status: 'aborted' })
    }

    // Cancel any stale pending interaction on the same conversation before registering a new one.
    const existingId = this.pendingIdByConv.get(interaction.conversationId)
    if (existingId) {
      this.settleEntry(existingId, 'cancelled', { status: 'aborted' })
    }

    return new Promise<InteractionGateOutcome>(resolve => {
      const onAbort = (): void => {
        this.settleEntry(interaction.id, 'cancelled', { status: 'aborted' })
      }
      signal.addEventListener('abort', onAbort, { once: true })

      const timer = setTimeout(() => {
        this.settleEntry(interaction.id, 'cancelled', { status: 'timeout' })
      }, timeoutMs)
      timer.unref?.()

      this.pendingById.set(interaction.id, {
        interaction,
        emit,
        resolve,
        timer,
        cleanupAbort: () => signal.removeEventListener('abort', onAbort),
      })
      this.pendingIdByConv.set(interaction.conversationId, interaction.id)

      try {
        emit({
          type: 'interaction_required',
          conversationId: interaction.conversationId,
          interaction,
        })
      } catch {
        this.settleEntry(interaction.id, 'cancelled', { status: 'aborted' })
      }
    })
  }

  respond(
    conversationId: string,
    interactionId: string,
    rawBody: unknown,
  ): { ok: true; interactionId: string; outcome: InteractionOutcome } {
    const entry = this.pendingById.get(interactionId)
    if (!entry || entry.interaction.conversationId !== conversationId) {
      throw new NotFoundException('找不到待处理的交互请求或已失效')
    }
    const { payload, outcome } = parseInteractionResponse(entry.interaction.kind, rawBody)
    this.settleEntry(interactionId, outcome, { status: 'responded', payload })
    return { ok: true, interactionId, outcome }
  }

  beforeApplicationShutdown(): void {
    for (const id of [...this.pendingById.keys()]) {
      this.settleEntry(id, 'cancelled', { status: 'aborted' })
    }
    this.sessionAllowedScopes.clear()
  }
}
