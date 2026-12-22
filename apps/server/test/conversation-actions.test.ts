import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { asc, eq } from 'drizzle-orm'
import type { ContextCompactionSummary } from '@atelier/shared'
import { projectHistoryForLlm } from '../src/agent/context-compactor.js'
import type { SequencedMessage } from '../src/agent/context-compactor.js'
import { executeStructuredCompaction } from '../src/agent/conversation-compactor.js'
import { ConversationTurnLock } from '../src/agent/conversation-turn-lock.service.js'
import { parseRegenerateRequest, prepareRegenerateTarget } from '../src/agent/turn-regenerate.js'
import { executeForkConversation } from '../src/chat/conversation-fork.js'
import { ConversationsController } from '../src/chat/conversations.controller.js'
import type { AtelierDb } from '../src/database/database.module.js'
import * as schema from '../src/database/schema.js'
import { buildDeepSeekMessages } from '../src/llm/deepseek.adapter.js'
import { buildGeminiContents } from '../src/llm/gemini.adapter.js'
import type { LlmStreamChunk } from '../src/llm/llm.types.js'

const DDL = `
CREATE TABLE conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL DEFAULT '新画室对话',
  provider text NOT NULL DEFAULT 'deepseek',
  model text NOT NULL DEFAULT 'deepseek-chat',
  thinking_level text NOT NULL DEFAULT 'auto',
  mode_id text NOT NULL DEFAULT 'free',
  mode_snapshot jsonb,
  enabled_tool_groups jsonb NOT NULL DEFAULT '[]'::jsonb,
  compact_before_seq bigint NOT NULL DEFAULT 0,
  context_epoch integer NOT NULL DEFAULT 0,
  compact_summary jsonb,
  pinned boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigserial NOT NULL,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role text NOT NULL,
  parts jsonb NOT NULL DEFAULT '[]'::jsonb,
  token_usage jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE generation_runs (
  prompt_id text PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  message_id uuid,
  tool_call_id text,
  workflow_id text NOT NULL DEFAULT '',
  workflow_hash text,
  state text NOT NULL DEFAULT 'queued',
  vars jsonb NOT NULL DEFAULT '{}'::jsonb,
  artifacts jsonb NOT NULL DEFAULT '[]'::jsonb,
  starred boolean NOT NULL DEFAULT false,
  error jsonb,
  parent_prompt_id text,
  parent_asset_id uuid,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
`

async function createDb() {
  const client = new PGlite()
  await client.waitReady
  await client.exec(DDL)
  const db = drizzle(client, { schema }) as unknown as AtelierDb
  return { db, close: () => client.close() }
}

test('projectHistoryForLlm replaces seq <= compactSummary.upToSeq with synthetic structured summary', () => {
  const rows: SequencedMessage[] = [
    { id: 'm1', seq: 1, conversationId: 'c1', role: 'user', parts: [{ type: 'text', text: '旧需求1' }], createdAt: '2026-01-01T00:00:00Z' },
    { id: 'm2', seq: 2, conversationId: 'c1', role: 'assistant', parts: [{ type: 'text', text: '旧回复1' }], createdAt: '2026-01-01T00:00:01Z' },
    { id: 'm3', seq: 3, conversationId: 'c1', role: 'user', parts: [{ type: 'text', text: '最新需求2' }], createdAt: '2026-01-01T00:00:02Z' },
  ]
  const summary: ContextCompactionSummary = {
    upToSeq: 2,
    compactedMessageCount: 2,
    summary: '### 创作目标与核心主题\n- 银发红瞳少女',
    createdAt: '2026-01-01T00:00:02Z',
  }
  const res = projectHistoryForLlm(rows, 2, { compactSummary: summary })
  assert.equal(res.history.length, 2)
  assert.ok(res.history[0]!.parts[0]?.type === 'text' && res.history[0]!.parts[0].text.includes('银发红瞳少女'))
  assert.equal(res.history[1]!.id, 'm3')
  assert.equal(res.compactedMessageIds.has('m1'), true)
  assert.equal(res.compactedMessageIds.has('m2'), true)
  assert.equal(res.compactedMessageIds.has('m3'), false)
})

test('executeStructuredCompaction generates LLM summary, updates contextEpoch, and skips when too short', async () => {
  const { db, close } = await createDb()
  try {
    const [conv] = await db.insert(schema.conversations).values({ title: '压缩测试' }).returning()
    await db.insert(schema.messages).values([
      { conversationId: conv!.id, role: 'user', parts: [{ type: 'text', text: '画一个雨夜霓虹少女' }] },
      { conversationId: conv!.id, role: 'assistant', parts: [{ type: 'text', text: '已为你提交草图' }] },
    ])

    const loadRawHistory = async (cid: string): Promise<SequencedMessage[]> => {
      const rows = await db.select().from(schema.messages).where(eq(schema.messages.conversationId, cid)).orderBy(asc(schema.messages.seq))
      return rows.map(r => ({
        id: r.id,
        seq: Number(r.seq),
        conversationId: r.conversationId,
        role: r.role,
        parts: r.parts,
        tokenUsage: r.tokenUsage ?? null,
        createdAt: r.createdAt.toISOString(),
      }))
    }

    let llmCalls = 0
    const fakeLlm = {
      async *streamTurn(): AsyncGenerator<LlmStreamChunk> {
        llmCalls += 1
        yield { type: 'text_delta', delta: '### 创作目标与核心主题\n- 雨夜霓虹少女\n### 当前进度与下一步待办\n- 准备精修光影' }
      },
    }
    const deps = {
      db,
      llm: fakeLlm as never,
      settings: { resolve: async () => ({ defaultProvider: 'deepseek' as const, defaultModel: 'deepseek-chat' }) } as never,
      turnLock: new ConversationTurnLock(),
      loadRawHistory,
    }

    // Only 1 real user turn -> skipped
    const skipped = await executeStructuredCompaction(deps, conv!.id)
    assert.equal(skipped.compacted, false)
    assert.equal(llmCalls, 0)

    // Add 2nd real user turn -> compacts first turn via LLM
    await db.insert(schema.messages).values([
      { conversationId: conv!.id, role: 'user', parts: [{ type: 'text', text: '把光影调柔和一点' }] },
      { conversationId: conv!.id, role: 'assistant', parts: [{ type: 'text', text: '好的，已调柔和' }] },
    ])

    const compacted = await executeStructuredCompaction(deps, conv!.id)
    assert.equal(compacted.compacted, true)
    assert.equal(llmCalls, 1)
    assert.equal(compacted.conversation.contextEpoch, 1)
    assert.equal(compacted.summary?.compactedMessageCount, 2)
    assert.ok(compacted.summary?.summary.includes('雨夜霓虹少女'))

    // Re-running without new turns is a clean no-op
    const skippedAgain = await executeStructuredCompaction(deps, conv!.id)
    assert.equal(skippedAgain.compacted, false)
    assert.equal(llmCalls, 1)
  } finally {
    await close()
  }
})

test('prepareRegenerateTarget edits user text preserving attachments, truncates only later messages, and preserves runs', async () => {
  const { db, close } = await createDb()
  try {
    const parsed = parseRegenerateRequest({ editedText: '新描述', thinkingLevel: 'high' })
    assert.equal(parsed.editedText, '新描述')
    assert.equal(parsed.thinkingLevel, 'high')

    const [conv] = await db.insert(schema.conversations).values({ title: '编辑重发' }).returning()
    const [u1, a1, u2, a2] = await db.insert(schema.messages).values([
      {
        conversationId: conv!.id,
        role: 'user',
        parts: [
          { type: 'image', path: '/tmp/ref.png', name: 'ref.png', mime: 'image/png' },
          { type: 'text', text: '旧描述1' },
        ],
      },
      { conversationId: conv!.id, role: 'assistant', parts: [{ type: 'text', text: '旧回复1' }] },
      { conversationId: conv!.id, role: 'user', parts: [{ type: 'text', text: '旧描述2' }] },
      { conversationId: conv!.id, role: 'assistant', parts: [{ type: 'text', text: '旧回复2' }] },
    ]).returning()

    await db.insert(schema.generationRuns).values({
      promptId: 'keep-me-1',
      conversationId: conv!.id,
      workflowId: 'demo',
      state: 'done',
    })

    const rawHistory: SequencedMessage[] = [u1!, a1!, u2!, a2!].map(r => ({
      id: r.id,
      seq: Number(r.seq),
      conversationId: r.conversationId,
      role: r.role,
      parts: r.parts,
      createdAt: r.createdAt.toISOString(),
    }))

    const prep = await prepareRegenerateTarget({
      db,
      conversationId: conv!.id,
      rawHistory,
      input: { messageId: u1!.id, editedText: '改后的新描述1' },
      currentCompactBeforeSeq: Number(a1!.seq),
      currentCompactSummary: { upToSeq: Number(a1!.seq), compactedMessageCount: 2, summary: 'old', createdAt: '2026-01-01T00:00:00Z' },
    })
    assert.equal(prep.ok, true)
    if (!prep.ok) return
    assert.equal(prep.clearSummary, true)
    assert.equal(prep.userMessage.parts.some(p => p.type === 'image' && p.path === '/tmp/ref.png'), true)
    assert.equal(prep.userMessage.parts.some(p => p.type === 'text' && p.text === '改后的新描述1'), true)

    const remainingMsgs = await db.select().from(schema.messages).where(eq(schema.messages.conversationId, conv!.id))
    assert.equal(remainingMsgs.length, 1)
    assert.equal(remainingMsgs[0]!.id, u1!.id)

    // generation_runs MUST still exist
    const runs = await db.select().from(schema.generationRuns).where(eq(schema.generationRuns.promptId, 'keep-me-1'))
    assert.equal(runs.length, 1)
  } finally {
    await close()
  }
})

test('executeForkConversation clones messages up to cutoff, remaps compactSummary, and detail() hydrates referenced runs', async () => {
  const { db, close } = await createDb()
  try {
    const [conv] = await db.insert(schema.conversations).values({ title: '主线企划' }).returning()
    const [m1, m2, m3] = await db.insert(schema.messages).values([
      { conversationId: conv!.id, role: 'user', parts: [{ type: 'text', text: '草图阶段' }] },
      {
        conversationId: conv!.id,
        role: 'tool',
        parts: [{ type: 'tool_result', callId: 'c1', name: 'comfyui_run', result: { ok: true }, promptIds: ['fork-run-1'] }],
      },
      { conversationId: conv!.id, role: 'user', parts: [{ type: 'text', text: '不应被复制的后续消息' }] },
    ]).returning()

    await db.insert(schema.generationRuns).values({
      promptId: 'fork-run-1',
      conversationId: conv!.id,
      workflowId: 'demo-t2i',
      state: 'done',
    })

    await db.update(schema.conversations).set({
      compactBeforeSeq: Number(m1!.seq),
      compactSummary: { upToSeq: Number(m1!.seq), compactedMessageCount: 1, summary: '草图摘要', createdAt: '2026-01-01T00:00:00Z' },
    }).where(eq(schema.conversations.id, conv!.id))

    const turnLock = new ConversationTurnLock()
    const ctrl = new ConversationsController(
      db,
      { resolve: async () => ({ defaultProvider: 'deepseek', defaultModel: 'deepseek-chat', defaultThinkingLevel: 'auto' }) } as never,
      turnLock,
      { runtime: null } as never,
      { discard: () => {} } as never,
    )

    const forked = await executeForkConversation(
      {
        db,
        turnLock,
        toDto: async row => ({
          id: row.id,
          title: row.title,
          provider: row.provider,
          model: row.model,
          thinkingLevel: row.thinkingLevel,
          modeId: row.modeId,
          contextEpoch: row.contextEpoch,
          compactSummary: row.compactSummary ?? null,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        }),
      },
      conv!.id,
      { upToMessageId: m2!.id },
    )
    assert.equal(forked.title, '主线企划 · 分支')
    assert.ok(forked.compactSummary && forked.compactSummary.upToSeq > 0)

    const detail = await ctrl.detail(forked.id)
    assert.equal(detail.messages.length, 2)
    assert.equal(detail.messages.some(m => m.id === m3!.id), false)
    assert.equal(detail.runs.length, 1)
    assert.equal(detail.runs[0]!.promptId, 'fork-run-1')

    // Forking on an assistant message with tool_call automatically includes the paired tool_result message
    const [conv2] = await db.insert(schema.conversations).values({ title: '工具配对测试' }).returning()
    const [tu, ta, tt] = await db.insert(schema.messages).values([
      { conversationId: conv2!.id, role: 'user', parts: [{ type: 'text', text: '画图' }] },
      { conversationId: conv2!.id, role: 'assistant', parts: [{ type: 'tool_call', callId: 'tc-1', name: 'comfyui_run', args: {} }] },
      { conversationId: conv2!.id, role: 'tool', parts: [{ type: 'tool_result', callId: 'tc-1', name: 'comfyui_run', result: { ok: true } }] },
    ]).returning()
    assert.ok(tu && ta && tt)
    const forkedPair = await executeForkConversation(
      {
        db,
        turnLock,
        toDto: async row => ({
          id: row.id,
          title: row.title,
          provider: row.provider,
          model: row.model,
          thinkingLevel: row.thinkingLevel,
          modeId: row.modeId,
          contextEpoch: row.contextEpoch,
          compactSummary: row.compactSummary ?? null,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        }),
      },
      conv2!.id,
      { upToMessageId: ta.id },
    )
    const forkedPairDetail = await ctrl.detail(forkedPair.id)
    assert.equal(forkedPairDetail.messages.length, 3)
    assert.equal(forkedPairDetail.messages[2]!.role, 'tool')
  } finally {
    await close()
  }
})

test('compacted synthetic user summary merges cleanly with retained user turn in Gemini & DeepSeek adapters', () => {
  const rows: SequencedMessage[] = [
    { id: 'm1', seq: 1, conversationId: 'c1', role: 'user', parts: [{ type: 'text', text: '旧消息' }], createdAt: '2026-01-01T00:00:00Z' },
    { id: 'm2', seq: 2, conversationId: 'c1', role: 'user', parts: [{ type: 'text', text: '当前消息' }], createdAt: '2026-01-01T00:00:01Z' },
  ]
  const { history } = projectHistoryForLlm(rows, 1, {
    compactSummary: { upToSeq: 1, compactedMessageCount: 1, summary: '结构化总结', createdAt: '2026-01-01T00:00:00Z' },
  })
  const ds = buildDeepSeekMessages('sys', history)
  assert.equal(ds.length, 2) // system + single merged user message
  assert.equal(ds[1]!.role, 'user')
  assert.ok(String(ds[1]!.content).includes('结构化总结') && String(ds[1]!.content).includes('当前消息'))

  const gm = buildGeminiContents(history)
  assert.equal(gm.length, 1) // single merged user turn
  assert.equal(gm[0]!.role, 'user')
})
