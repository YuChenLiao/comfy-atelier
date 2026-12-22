import assert from 'node:assert/strict'
import test from 'node:test'
import type { ToolSpec } from 'agent-comfyui-workbench-core'
import type { AtelierSseEvent } from '@atelier/shared'
import type { AtelierDb } from '../src/database/database.module.js'
import type { WorkbenchService } from '../src/workbench/workbench.service.js'
import { evaluateToolApproval } from '../src/agent/approval-policy.js'
import { createAskUserTool } from '../src/agent/ask-user-tool.js'
import { InteractionGateService } from '../src/agent/interaction-gate.service.js'
import { executeToolBatchStep } from '../src/agent/tool-step-runner.js'
import { validateAgentPermissionsInput } from '../src/settings/settings-parsers.js'

test('evaluateToolApproval enforces auto, expensive_only, and strict modes accurately', () => {
  // auto allows everything
  assert.equal(
    evaluateToolApproval({ mode: 'auto', toolName: 'comfyui_run_batch', args: {}, computeMode: 'cloud', turnKind: 'user' }).required,
    false,
  )

  // expensive_only: local single comfyui_run allowed; cloud comfyui_run, batch, workflow edit gated
  assert.equal(
    evaluateToolApproval({ mode: 'expensive_only', toolName: 'comfyui_run', args: { workflowId: 't2i' }, computeMode: 'local', turnKind: 'user' }).required,
    false,
  )
  const cloudRun = evaluateToolApproval({
    mode: 'expensive_only',
    toolName: 'comfyui_run',
    args: { workflowId: 't2i' },
    computeMode: 'cloud',
    activeCloudName: 'RunningHub',
    turnKind: 'user',
  })
  assert.equal(cloudRun.required, true)
  if (cloudRun.required) {
    assert.equal(cloudRun.riskLevel, 'high')
    assert.ok(cloudRun.reason.includes('RunningHub'))
  }

  const batchRun = evaluateToolApproval({
    mode: 'expensive_only',
    toolName: 'comfyui_run_batch',
    args: { workflowId: 't2i', variants: [{ seed: 1 }, { seed: 2 }] },
    computeMode: 'local',
    turnKind: 'user',
  })
  assert.equal(batchRun.required, true)
  if (batchRun.required) assert.ok(batchRun.summary.includes('2 组变体'))

  assert.equal(
    evaluateToolApproval({ mode: 'expensive_only', toolName: 'comfyui_workflow_edit', args: {}, computeMode: 'local', turnKind: 'user' }).required,
    true,
  )
  assert.equal(
    evaluateToolApproval({ mode: 'expensive_only', toolName: 'atelier_save_creative_mode', args: {}, computeMode: 'local', turnKind: 'user' }).required,
    true,
  )

  // Read-only tools & background reactive turns are never gated
  assert.equal(
    evaluateToolApproval({ mode: 'strict', toolName: 'atelier_knowledge_search', args: {}, computeMode: 'cloud', turnKind: 'user' }).required,
    false,
  )
  assert.equal(
    evaluateToolApproval({ mode: 'strict', toolName: 'comfyui_run', args: {}, computeMode: 'cloud', turnKind: 'reactive' }).required,
    false,
  )

  // strict gates local single comfyui_run and fails closed on unknown tools
  assert.equal(
    evaluateToolApproval({ mode: 'strict', toolName: 'comfyui_run', args: { workflowId: 't2i' }, computeMode: 'local', turnKind: 'user' }).required,
    true,
  )
  assert.equal(
    evaluateToolApproval({ mode: 'strict', toolName: 'future_write_tool', args: {}, computeMode: 'local', turnKind: 'user' }).required,
    true,
  )

  // Material import_bundle / trimmed action & comfyui_doctor bootstrap are gated; doctor check is allowed
  assert.equal(
    evaluateToolApproval({ mode: 'expensive_only', toolName: 'comfyui_material', args: { action: ' import_bundle ' }, computeMode: 'local', turnKind: 'user' }).required,
    true,
  )
  assert.equal(
    evaluateToolApproval({ mode: 'expensive_only', toolName: 'comfyui_doctor', args: { action: 'bootstrap' }, computeMode: 'local', turnKind: 'user' }).required,
    true,
  )
  assert.equal(
    evaluateToolApproval({ mode: 'strict', toolName: 'comfyui_doctor', args: { action: 'check' }, computeMode: 'local', turnKind: 'user' }).required,
    false,
  )
})

test('InteractionGateService handles respond, validation, abort, and graceful shutdown cleanly', async () => {
  const gate = new InteractionGateService()
  const events: AtelierSseEvent[] = []
  const ac = new AbortController()

  const reqPromise = gate.requestInteraction({
    interaction: {
      id: 'int-1',
      kind: 'tool_approval',
      conversationId: 'conv-1',
      callId: 'call-1',
      toolName: 'comfyui_run_batch',
      riskLevel: 'high',
      reason: '批量生图',
      summary: '运行 4 组',
      args: { count: 4 },
      createdAt: new Date().toISOString(),
    },
    signal: ac.signal,
    emit: ev => events.push(ev),
  })

  assert.equal(gate.getPendingForConversation('conv-1')?.id, 'int-1')
  assert.equal(events[0]?.type, 'interaction_required')

  // Rejects invalid payload (non-object editedArgs / wrong kind)
  assert.throws(() => gate.respond('conv-1', 'int-1', { kind: 'ask_user' }), /交互响应类型不匹配/)
  assert.throws(() => gate.respond('conv-1', 'int-1', { kind: 'tool_approval', decision: 'approve', editedArgs: [1, 2] }), /editedArgs/)

  // Valid approve resolves & clears pending map
  const res = gate.respond('conv-1', 'int-1', {
    kind: 'tool_approval',
    decision: 'approve',
    editedArgs: { count: 2 },
  })
  assert.equal(res.outcome, 'approved')
  assert.equal(gate.getPendingForConversation('conv-1'), null)

  // Duplicate respond returns 404
  assert.throws(() => gate.respond('conv-1', 'int-1', { kind: 'tool_approval', decision: 'approve' }), /找不到待处理的交互请求/)

  const outcome = await reqPromise
  assert.equal(outcome.status, 'responded')
  if (outcome.status === 'responded' && outcome.payload.kind === 'tool_approval') {
    assert.deepEqual(outcome.payload.editedArgs, { count: 2 })
  }
  assert.equal(events[1]?.type, 'interaction_resolved')

  // beforeApplicationShutdown cancels pending interactions without hanging
  const p2 = gate.requestInteraction({
    interaction: {
      id: 'int-2',
      kind: 'ask_user',
      conversationId: 'conv-2',
      callId: 'call-2',
      questions: [{ id: 'q1', question: '比例？', options: [{ label: '16:9' }, { label: '9:16' }] }],
      createdAt: new Date().toISOString(),
    },
    signal: new AbortController().signal,
    emit: () => {},
  })
  gate.beforeApplicationShutdown()
  const out2 = await p2
  assert.equal(out2.status, 'aborted')
  assert.equal(gate.getPendingForConversation('conv-2'), null)
})

test('executeToolBatchStep integrates atelier_ask_user and approval editedArgs / rejection', async () => {
  const gate = new InteractionGateService()
  const events: AtelierSseEvent[] = []
  const emit = (ev: AtelierSseEvent): void => { events.push(ev) }
  const askTool = createAskUserTool({ interactionGate: gate, emit })
  const executedArgs: Array<Record<string, unknown>> = []
  const batchTool: ToolSpec = {
    name: 'comfyui_run_batch',
    description: 'batch',
    parameters: { type: 'object', properties: {} },
    execute: async args => {
      executedArgs.push(args)
      return { ok: true, submitted: args.count }
    },
  }
  const tools = new Map<string, ToolSpec>([
    [askTool.name, askTool],
    [batchTool.name, batchTool],
  ])
  const fakeWorkbench = {
    outputDir: '/tmp',
    runtime: { driver: { mode: 'local' } },
  } as unknown as WorkbenchService

  // 1) atelier_ask_user suspends until respond() and returns structured answers
  const askRun = executeToolBatchStep({
    db: {} as AtelierDb,
    workbench: fakeWorkbench,
    interactionGate: gate,
    approvalMode: 'expensive_only',
    turnKind: 'user',
    conversationId: 'conv-a',
    assistantId: 'asst-1',
    contextEpoch: 0,
    pendingCalls: [{
      callId: 'c-ask',
      name: 'atelier_ask_user',
      args: {
        title: '选择画幅',
        questions: [{ id: 'ratio', question: '想要什么比例？', options: [{ label: '竖屏 2:3', recommended: true }, { label: '横屏 16:9' }] }],
      },
    }],
    resolveTool: name => tools.get(name),
    allowDeliverNotice: false,
    emit,
    signal: new AbortController().signal,
  })

  const pendingAsk = gate.getPendingForConversation('conv-a')
  assert.ok(pendingAsk && pendingAsk.kind === 'ask_user')
  gate.respond('conv-a', pendingAsk.id, {
    kind: 'ask_user',
    answers: { ratio: { selected: ['竖屏 2:3'], customText: '留白多一点' } },
  })
  const askResults = await askRun
  assert.equal(askResults[0]?.type, 'tool_result')
  if (askResults[0]?.type === 'tool_result') {
    assert.equal(askResults[0].isError, false)
    const resObj = askResults[0].result as { status: string; answers: Array<{ selected: string[]; customText?: string }> }
    assert.equal(resObj.status, 'answered')
    assert.deepEqual(resObj.answers[0]?.selected, ['竖屏 2:3'])
    assert.equal(resObj.answers[0]?.customText, '留白多一点')
  }

  // 2) comfyui_run_batch approved with editedArgs runs with modified args
  const approveRun = executeToolBatchStep({
    db: {} as AtelierDb,
    workbench: fakeWorkbench,
    interactionGate: gate,
    approvalMode: 'expensive_only',
    turnKind: 'user',
    conversationId: 'conv-b',
    assistantId: 'asst-2',
    contextEpoch: 0,
    pendingCalls: [{ callId: 'c-batch-1', name: 'comfyui_run_batch', args: { workflowId: 't2i', count: 8 } }],
    resolveTool: name => tools.get(name),
    allowDeliverNotice: false,
    emit,
    signal: new AbortController().signal,
  })
  const pendingBatch1 = gate.getPendingForConversation('conv-b')
  assert.ok(pendingBatch1 && pendingBatch1.kind === 'tool_approval')
  gate.respond('conv-b', pendingBatch1.id, {
    kind: 'tool_approval',
    decision: 'approve',
    editedArgs: { workflowId: 't2i', count: 2 },
  })
  await approveRun
  assert.deepEqual(executedArgs, [{ workflowId: 't2i', count: 2 }])

  // 3) comfyui_run_batch rejected skips execution and returns user_rejected
  const rejectRun = executeToolBatchStep({
    db: {} as AtelierDb,
    workbench: fakeWorkbench,
    interactionGate: gate,
    approvalMode: 'expensive_only',
    turnKind: 'user',
    conversationId: 'conv-c',
    assistantId: 'asst-3',
    contextEpoch: 0,
    pendingCalls: [{ callId: 'c-batch-2', name: 'comfyui_run_batch', args: { workflowId: 't2i', count: 8 } }],
    resolveTool: name => tools.get(name),
    allowDeliverNotice: false,
    emit,
    signal: new AbortController().signal,
  })
  const pendingBatch2 = gate.getPendingForConversation('conv-c')
  assert.ok(pendingBatch2 && pendingBatch2.kind === 'tool_approval')
  gate.respond('conv-c', pendingBatch2.id, {
    kind: 'tool_approval',
    decision: 'reject',
    reason: '先跑 1 张看效果',
  })
  const rejectResults = await rejectRun
  assert.equal(executedArgs.length, 1) // still 1, not executed!
  assert.equal(rejectResults[0]?.type, 'tool_result')
  if (rejectResults[0]?.type === 'tool_result') {
    assert.equal(rejectResults[0].isError, true)
    const errObj = rejectResults[0].result as { code: string; message: string }
    assert.equal(errObj.code, 'user_rejected')
    assert.ok(errObj.message.includes('先跑 1 张看效果'))
  }
})

test('Layer A permissions: deny > budget guardrails > explicit rules > session allowlist > approvalMode', () => {
  const permissions = {
    rules: [
      { id: 'r-allow-cloud', tool: 'comfyui_run', computeMode: 'cloud' as const, decision: 'allow' as const },
      { id: 'r-deny-cloud', tool: 'comfyui_run', computeMode: 'cloud' as const, decision: 'deny' as const, note: '禁止云端自动出图' },
      { id: 'r-allow-local-batch', tool: 'comfyui_run_batch', computeMode: 'local' as const, decision: 'allow' as const },
      { id: 'r-wildcard-deny', tool: '*', decision: 'deny' as const },
    ],
    guardrails: {
      maxBatchSize: 4,
      maxCloudRunsPerTurn: 2,
      maxToolStepsPerTurn: 8,
    },
  }

  // 1) Explicit deny overrides auto mode AND explicit allow
  const deniedCloud = evaluateToolApproval({
    mode: 'auto',
    toolName: 'comfyui_run',
    args: { workflowId: 't2i' },
    computeMode: 'cloud',
    turnKind: 'user',
    permissions,
  })
  assert.equal(deniedCloud.decision, 'deny')
  if (deniedCloud.decision === 'deny') {
    assert.ok(deniedCloud.reason.includes('禁止云端自动出图'))
  }

  // 2) Wildcard '*' deny must NOT block internal meta tools
  assert.equal(
    evaluateToolApproval({
      mode: 'strict',
      toolName: 'atelier_ask_user',
      args: {},
      computeMode: 'local',
      turnKind: 'user',
      permissions,
    }).decision,
    'allow',
  )
  assert.equal(
    evaluateToolApproval({
      mode: 'strict',
      toolName: 'atelier_enable_tools',
      args: {},
      computeMode: 'local',
      turnKind: 'user',
      permissions,
    }).decision,
    'allow',
  )

  // 3) Budget guardrail forces ask with budgetGuardrail=true even under auto mode & session allowlist
  const batchGuard = evaluateToolApproval({
    mode: 'auto',
    toolName: 'comfyui_run_batch',
    args: { workflowId: 't2i', variants: [{ seed: 1 }, { seed: 2 }, { seed: 3 }, { seed: 4 }, { seed: 5 }] },
    computeMode: 'local',
    turnKind: 'user',
    permissions: { rules: [{ id: 'r1', tool: 'comfyui_run_batch', decision: 'allow' }], guardrails: permissions.guardrails },
    sessionAllowedScopes: new Set(['comfyui_run_batch@local']),
  })
  assert.equal(batchGuard.decision, 'ask')
  if (batchGuard.decision === 'ask') {
    assert.equal(batchGuard.budgetGuardrail, true)
    assert.ok(batchGuard.reason.includes('护栏'))
  }

  const cloudGuard = evaluateToolApproval({
    mode: 'auto',
    toolName: 'comfyui_run',
    args: { workflowId: 't2i' },
    computeMode: 'cloud',
    turnKind: 'user',
    permissions: { rules: [], guardrails: permissions.guardrails },
    turnCloudRuns: 2,
  })
  assert.equal(cloudGuard.decision, 'ask')
  if (cloudGuard.decision === 'ask') {
    assert.equal(cloudGuard.budgetGuardrail, true)
    assert.ok(cloudGuard.reason.includes('2 / 2'))
  }

  // 4) Explicit allow rule with computeMode/action skips prompt under expensive_only/strict
  const allowedBatch = evaluateToolApproval({
    mode: 'strict',
    toolName: 'comfyui_run_batch',
    args: { workflowId: 't2i', variants: [{ seed: 1 }, { seed: 2 }] },
    computeMode: 'local',
    turnKind: 'user',
    permissions: { rules: [{ id: 'r2', tool: 'comfyui_run_batch', computeMode: 'local', decision: 'allow' }], guardrails: permissions.guardrails },
  })
  assert.equal(allowedBatch.decision, 'allow')
})

test('executeToolBatchStep enforces permission_denied and rememberForSession allowlist', async () => {
  const gate = new InteractionGateService()
  const events: AtelierSseEvent[] = []
  const emit = (ev: AtelierSseEvent): void => { events.push(ev) }
  let runCount = 0
  const batchTool: ToolSpec = {
    name: 'comfyui_run_batch',
    description: 'batch',
    parameters: { type: 'object', properties: {} },
    execute: async () => {
      runCount += 1
      return { ok: true, runCount }
    },
  }
  const tools = new Map<string, ToolSpec>([[batchTool.name, batchTool]])
  const fakeWorkbench = {
    outputDir: '/tmp',
    runtime: { driver: { mode: 'local' } },
  } as unknown as WorkbenchService

  // 1) Deny rule blocks immediately without opening an approval card
  const denyResults = await executeToolBatchStep({
    db: {} as AtelierDb,
    workbench: fakeWorkbench,
    interactionGate: gate,
    approvalMode: 'auto',
    permissions: {
      rules: [{ id: 'd1', tool: 'comfyui_run_batch', decision: 'deny', note: '已锁死批跑' }],
      guardrails: { maxBatchSize: 12, maxCloudRunsPerTurn: 4, maxToolStepsPerTurn: 10 },
    },
    turnKind: 'user',
    conversationId: 'conv-perm-deny',
    assistantId: 'asst-p1',
    contextEpoch: 0,
    pendingCalls: [{ callId: 'c-deny', name: 'comfyui_run_batch', args: { workflowId: 't2i', count: 2 } }],
    resolveTool: name => tools.get(name),
    allowDeliverNotice: false,
    emit,
    signal: new AbortController().signal,
  })
  assert.equal(runCount, 0)
  assert.equal(gate.getPendingForConversation('conv-perm-deny'), null)
  if (denyResults[0]?.type === 'tool_result') {
    assert.equal(denyResults[0].isError, true)
    const errObj = denyResults[0].result as { code: string; message: string }
    assert.equal(errObj.code, 'permission_denied')
    assert.ok(errObj.message.includes('已锁死批跑'))
  }

  // 2) Approving with rememberForSession=true grants scope so 2nd call skips prompt
  const firstRun = executeToolBatchStep({
    db: {} as AtelierDb,
    workbench: fakeWorkbench,
    interactionGate: gate,
    approvalMode: 'expensive_only',
    turnKind: 'user',
    conversationId: 'conv-perm-session',
    assistantId: 'asst-p2',
    contextEpoch: 0,
    pendingCalls: [{ callId: 'c-s1', name: 'comfyui_run_batch', args: { workflowId: 't2i', count: 2 } }],
    resolveTool: name => tools.get(name),
    allowDeliverNotice: false,
    emit,
    signal: new AbortController().signal,
  })
  const pending1 = gate.getPendingForConversation('conv-perm-session')
  assert.ok(pending1 && pending1.kind === 'tool_approval' && pending1.scopeKey)
  gate.respond('conv-perm-session', pending1.id, {
    kind: 'tool_approval',
    decision: 'approve',
    rememberForSession: true,
  })
  await firstRun
  assert.equal(runCount, 1)
  assert.equal(gate.getSessionAllowedScopes('conv-perm-session').length, 1)

  // 2nd call executes immediately without suspending
  await executeToolBatchStep({
    db: {} as AtelierDb,
    workbench: fakeWorkbench,
    interactionGate: gate,
    approvalMode: 'expensive_only',
    turnKind: 'user',
    conversationId: 'conv-perm-session',
    assistantId: 'asst-p3',
    contextEpoch: 0,
    pendingCalls: [{ callId: 'c-s2', name: 'comfyui_run_batch', args: { workflowId: 't2i', count: 2 } }],
    resolveTool: name => tools.get(name),
    allowDeliverNotice: false,
    emit,
    signal: new AbortController().signal,
  })
  assert.equal(runCount, 2)

  // Clearing session scopes revokes allowlist
  assert.equal(gate.clearSessionScopes('conv-perm-session'), 1)
  assert.equal(gate.getSessionAllowedScopes('conv-perm-session').length, 0)
})

test('validateAgentPermissionsInput rejects invalid rules and out-of-range guardrails', () => {
  assert.throws(() => validateAgentPermissionsInput(null), /JSON 对象/)
  assert.throws(
    () => validateAgentPermissionsInput({
      rules: [{ id: '1', tool: 'bad tool!', decision: 'allow' }],
      guardrails: { maxBatchSize: 12, maxCloudRunsPerTurn: 4, maxToolStepsPerTurn: 10 },
    }),
    /tool/,
  )
  assert.throws(
    () => validateAgentPermissionsInput({ rules: [], guardrails: { maxBatchSize: 999 } }),
    /maxBatchSize/,
  )
  const valid = validateAgentPermissionsInput({
    rules: [
      { id: 'r1', tool: 'ComfyUI_Run', computeMode: 'cloud', decision: 'deny', note: 'no cloud' },
      { id: 'r1', tool: 'comfyui_rerun', decision: 'ask' },
      { id: 'r1-2', tool: 'comfyui_workflow_edit', decision: 'deny' },
    ],
    guardrails: { maxBatchSize: 6, maxCloudRunsPerTurn: 2, maxToolStepsPerTurn: 12 },
  })
  assert.equal(valid.rules.length, 3)
  assert.equal(valid.rules[0]?.tool, 'comfyui_run')
  assert.equal(new Set(valid.rules.map(r => r.id)).size, 3)
  assert.equal(valid.guardrails.maxBatchSize, 6)
})

test('M7-A+ review regressions: runs/grid batch counting, non-user deny/guardrails, editedArgs re-eval, explicit ask, case-insensitivity, cloud counting', async () => {
  const guardrails = { maxBatchSize: 4, maxCloudRunsPerTurn: 3, maxToolStepsPerTurn: 10 }

  // 1) Real comfyui_run_batch schema: args.runs & args.grid Cartesian product
  const runsOverflow = evaluateToolApproval({
    mode: 'auto',
    toolName: 'comfyui_run_batch',
    args: { workflow: { id: 'flux_t2i' }, runs: [{}, {}, {}, {}, {}] },
    computeMode: 'local',
    turnKind: 'user',
    permissions: { rules: [], guardrails },
  })
  assert.equal(runsOverflow.decision, 'ask')
  if (runsOverflow.decision === 'ask') {
    assert.equal(runsOverflow.budgetGuardrail, true)
    assert.ok(runsOverflow.summary.includes('flux_t2i'))
    assert.ok(runsOverflow.summary.includes('5 组变体'))
  }

  const gridOverflow = evaluateToolApproval({
    mode: 'auto',
    toolName: 'comfyui_run_batch',
    args: { workflow: { id: 'sdxl' }, grid: { cfg: [4, 6, 8], steps: [20, 30] } },
    computeMode: 'local',
    turnKind: 'user',
    permissions: { rules: [], guardrails },
  })
  assert.equal(gridOverflow.decision, 'ask')
  if (gridOverflow.decision === 'ask') {
    assert.equal(gridOverflow.budgetGuardrail, true)
    assert.ok(gridOverflow.reason.includes('6 组'))
  }

  // 2) Single-batch cloud overflow: turnCloudRuns=0 + 4 incoming > maxCloudRunsPerTurn(3)
  const cloudBatchOverflow = evaluateToolApproval({
    mode: 'auto',
    toolName: 'comfyui_run_batch',
    args: { workflow: { id: 't2i' }, runs: [{}, {}, {}, {}] },
    computeMode: 'cloud',
    turnKind: 'user',
    permissions: { rules: [], guardrails },
    turnCloudRuns: 0,
  })
  assert.equal(cloudBatchOverflow.decision, 'ask')
  if (cloudBatchOverflow.decision === 'ask') {
    assert.equal(cloudBatchOverflow.budgetGuardrail, true)
    assert.ok(cloudBatchOverflow.reason.includes('+4'))
  }

  // 3) Explicit DENY & cloud guardrails apply in reactive and refine turns (cannot bypass)
  const reactiveDeny = evaluateToolApproval({
    mode: 'auto',
    toolName: 'comfyui_run',
    args: { workflowId: 't2i' },
    computeMode: 'cloud',
    turnKind: 'reactive',
    permissions: {
      rules: [{ id: 'd-cloud', tool: 'ComfyUI_Run', computeMode: 'cloud', decision: 'deny', note: '禁云端' }],
      guardrails,
    },
  })
  assert.equal(reactiveDeny.decision, 'deny')

  const refineCloudGuard = evaluateToolApproval({
    mode: 'auto',
    toolName: 'comfyui_run',
    args: { workflowId: 't2i' },
    computeMode: 'cloud',
    turnKind: 'refine',
    permissions: { rules: [], guardrails },
    turnCloudRuns: 3,
  })
  assert.equal(refineCloudGuard.decision, 'deny')

  // 4) Explicit ASK rule omits scopeKey so UI does not show no-op rememberForSession
  const explicitAsk = evaluateToolApproval({
    mode: 'auto',
    toolName: 'comfyui_run',
    args: { workflowId: 't2i' },
    computeMode: 'local',
    turnKind: 'user',
    permissions: { rules: [{ id: 'a1', tool: 'comfyui_run', decision: 'ask', note: '总是确认' }], guardrails },
  })
  assert.equal(explicitAsk.decision, 'ask')
  if (explicitAsk.decision === 'ask') {
    assert.equal(explicitAsk.scopeKey, undefined)
  }

  // 5) editedArgs re-evaluation blocks deny escalation & prevents rememberForSession on guardrail trip
  const gate = new InteractionGateService()
  let workflowExecCount = 0
  const wfTool: ToolSpec = {
    name: 'comfyui_workflow',
    description: 'wf',
    parameters: { type: 'object', properties: {} },
    execute: async () => {
      workflowExecCount += 1
      return { ok: true }
    },
  }
  const cloudRunTool: ToolSpec = {
    name: 'comfyui_run_batch',
    description: 'batch',
    parameters: { type: 'object', properties: {} },
    execute: async args => {
      if (args.partialFail) {
        return {
          ok: false,
          runs: [
            { prompt_id: 'p-1', workflowId: 't2i' },
            { prompt_id: 'p-2', workflowId: 't2i' },
          ],
        }
      }
      return { ok: true }
    },
  }
  const statusPollTool: ToolSpec = {
    name: 'comfyui_run',
    description: 'run',
    parameters: { type: 'object', properties: {} },
    execute: async () => ({ ok: true, status: 'running' }),
  }
  const tools = new Map<string, ToolSpec>([
    [wfTool.name, wfTool],
    [cloudRunTool.name, cloudRunTool],
    [statusPollTool.name, statusPollTool],
  ])
  const cloudWorkbench = {
    outputDir: '/tmp',
    runtime: { driver: { mode: 'cloud' } },
  } as unknown as WorkbenchService

  const editEscalateRun = executeToolBatchStep({
    db: {} as AtelierDb,
    workbench: cloudWorkbench,
    interactionGate: gate,
    approvalMode: 'strict',
    permissions: {
      rules: [{ id: 'deny-del', tool: 'comfyui_workflow', action: 'delete', decision: 'deny', note: '禁删工作流' }],
      guardrails,
    },
    turnKind: 'user',
    conversationId: 'conv-escalate',
    assistantId: 'asst-e1',
    contextEpoch: 0,
    pendingCalls: [{ callId: 'c-wf', name: 'comfyui_workflow', args: { action: 'import' } }],
    resolveTool: name => tools.get(name),
    allowDeliverNotice: false,
    emit: () => {},
    signal: new AbortController().signal,
  })
  const pendingWf = gate.getPendingForConversation('conv-escalate')
  assert.ok(pendingWf && pendingWf.kind === 'tool_approval')
  gate.respond('conv-escalate', pendingWf.id, {
    kind: 'tool_approval',
    decision: 'approve',
    rememberForSession: true,
    editedArgs: { action: 'delete' },
  })
  const escalateRes = await editEscalateRun
  assert.equal(workflowExecCount, 0)
  assert.equal(gate.getSessionAllowedScopes('conv-escalate').length, 0)
  if (escalateRes[0]?.type === 'tool_result') {
    assert.equal(escalateRes[0].isError, true)
    assert.equal((escalateRes[0].result as { code: string }).code, 'permission_denied')
  }

  // 6) Status poll (promptId present) does NOT increment turnCloudRunCounter
  const counter = { count: 0 }
  await executeToolBatchStep({
    db: {} as AtelierDb,
    workbench: cloudWorkbench,
    interactionGate: gate,
    approvalMode: 'auto',
    permissions: { rules: [], guardrails },
    turnCloudRunCounter: counter,
    turnKind: 'user',
    conversationId: 'conv-poll',
    assistantId: 'asst-p1',
    contextEpoch: 0,
    pendingCalls: [{ callId: 'c-poll', name: 'comfyui_run', args: { promptId: 'existing-id' } }],
    resolveTool: name => tools.get(name),
    allowDeliverNotice: false,
    emit: () => {},
    signal: new AbortController().signal,
  })
  assert.equal(counter.count, 0)
})
