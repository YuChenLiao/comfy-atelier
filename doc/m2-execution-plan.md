# M2 执行计划：异步后台执行 + 会话级常驻事件流 + 服务端响应式唤醒（Reactive Agent Loop）

> 创建日期：2026-12-20（已通过独立架构子代理源码级审核并完成 P0/P1 修订定稿）
> 前置基线：M1 已收官（`master @ 22e3a1d`），依赖 `agent-comfyui-workbench-core@^0.11.3`（具备 `RunRegistry.subscribe()`、全驱动 `upsert`、`failed -> done` 恢复与 `deliverNotice` 钩子）。
> 目标：在不破坏 M1 调度红线与 P0 本地安全边界的前提下，打通**「会话级常驻 SSE 推流 → 前端卡片零轮询实时同步 → `@cwb/core` 异步出图完成自动唤醒 Agent 汇报/跟进」**完整闭环。

---

## 一、M1 现状基线与 M2 真正缺口

对照 [roadmap-m1-m5.md](./roadmap-m1-m5.md) 的 M2 目标，先盘点 M1 已完成与仍缺失的能力，避免重复建设：

| M2 规划能力 | M1 已落地基线 | M2 真正需要补齐的缺口 |
| --- | --- | --- |
| **1. 进程重启断线自愈** | `RunSyncService.reconcileOnStartup()` 已对缺失/stale 记录标 `unknown` 并支持手动 `recheck` | 需确保重启恢复/历史补建**绝不触发**过期的 Reactive 自动唤醒（防重启僵尸唤醒风暴）；页面刷新时 `GET /api/conversations/:id` 直接合并内存活跃态（`progress`/`queuePosition`/`previewSeq`），实现零额外 `/status` 请求恢复。 |
| **2. 会话级常驻 SSE 通道** | 仅有单回合 `POST /api/conversations/:id/chat` 临时 SSE；卡片靠每 1.5s 轮询 `GET /api/runs/:promptId/status` | 新增 `@Global() EventsModule`（`ConversationEventBus`）与 `GET /api/conversations/:id/events` 常驻 SSE，实时推送任务状态/进度/潜空间帧序号/终态产物与后台/镜像回合流，支持多标签页同步；前端卡片在线时停止高频轮询，仅在 SSE 断开降级时回退轮询。 |
| **3. 接通 `deliverNotice` 与响应式唤醒** | `AgentLoopService` 尚未传 `deliverNotice`，且 `@cwb/core` 会受本机 `~/.dsh-comfyui-workbench/settings.json` toggles 覆盖；无 `FollowupQueue` | 在 `WorkbenchService` 通过 `createToolDepsFromDriver` 重新装配 `run`/`rerun`/`run_batch` 注入实时 `runWait`/`notifyMode` 回调（彻底隔离本机 toggles 污染，原生复用 `@cwb/core` `done-only` 语义）；构建会话级 `FollowupQueueService`（与 `ConversationTurnLock` 协同互斥 + 批量合并 + 熔断防套娃）+ `POST /api/conversations/:id/abort` 统一中止控制。 |

---

## 二、核心架构与关键契约设计

### 2.1 单向 NestJS 模块依赖图（严禁循环依赖与 `forwardRef`）

```mermaid
flowchart TB
  DbMod["DatabaseModule (@Global)"]
  EvMod["EventsModule (@Global)\nConversationEventBus"]
  SetMod["SettingsModule\nSettingsService (含同步 reactiveFollowup 缓存)"]
  WbMod["WorkbenchModule\nWorkbenchService · RunSyncService"]
  AgMod["AgentModule\nConversationTurnLock · FollowupQueueService · AgentLoopService"]
  ChatMod["ChatModule\nChatController · ConversationsController"]

  SetMod --> DbMod
  WbMod --> DbMod & SetMod & EvMod
  AgMod --> DbMod & SetMod & WbMod & EvMod
  ChatMod --> DbMod & WbMod & AgMod & EvMod
```

- **`ConversationEventBus` 独立收口**：从 Task 2 起直接落地在 `apps/server/src/events/events.module.ts`（`@Global()`），由 `WorkbenchModule`、`AgentModule`、`ChatModule` 单向依赖。
- **解除 `AgentLoopService <-> FollowupQueueService` 互注**：`FollowupQueueService` **不注入** `AgentLoopService`，而是暴露 `registerRunner(fn: (conversationId: string, noticeText: string) => Promise<void>)`，由 `AgentLoopService.onModuleInit()` 注册执行回调，保持严格单向依赖 `AgentLoopService -> FollowupQueueService`。

### 2.2 事件流分层、多标签页去重与时序契约

```mermaid
flowchart LR
  Core["@cwb/core RunRegistry\n(submit / update / preview / preview_dropped)"]
  Sync["RunSyncService\n(callId 预登记 + DB 投影 + 节流广播)"]
  Bus["ConversationEventBus\n(按 conversationId 扇出 + OnModuleDestroy 优雅关闭)"]
  Queue["FollowupQueueService\n(deliverNotice 入队 → 防抖合并 → onRelease 异步排空)"]
  Agent["AgentLoopService\n(runUserTurn / runReactiveTurn + 统一 AbortRegistry)"]
  SSE_Chat["POST /api/conversations/:id/chat\n(携带 clientTurnId 的用户主动回合 SSE)"]
  SSE_Ev["GET /api/conversations/:id/events\n(会话常驻 SSE：connected + run_updated + 回合流 + heartbeat)"]
  Web["apps/web\n(useConversationEvents + useConversationStreams + GenerationRunCard)"]

  Core --> Sync --> Bus
  Core -->|"exec.deliverNotice(text)"| Queue -->|"registered runner"| Agent
  Agent -->|"用户回合直接写响应"| SSE_Chat
  Agent -->|"Reactive 回合 + 用户回合镜像"| Bus
  Bus --> SSE_Ev --> Web
  SSE_Chat --> Web
```

#### 单标签页去重与并发竞态防线（解决先到竞态）
- **客户端预生成 `clientTurnId`**：
  - `ChatRequestInput` 增加可选字段 `clientTurnId?: string`（UUID，前端发起 `POST /chat` 前调用 `crypto.randomUUID()` 生成并预先写入本地 `ownTurnIds` Set，回合结束清理）。
  - 服务端优先采纳 `clientTurnId`（未传则服务端生成 UUID）作为本次回合的 `turnId`，并**附带在所有回合级 SSE 事件上**（`turn_start`、`reasoning_delta`、`text_delta`、`tool_call_start`、`tool_progress`、`tool_call_end`、`message_committed`、`turn_error`、`turn_end`）。
  - 发起标签页在 `GET /events` 上遇到 `event.turnId` 命中 `ownTurnIds` 时直接忽略，避免 `GET /events` 早于 `POST /chat` 响应头到达导致的双倍渲染；同会话的其他标签页因 `ownTurnIds` 不含该 `turnId`，可无缝实时接收完整流式输出。
  - 前端 `setMessages` 同时按 `msg.id` 做幂等去重兜底。
- **Reactive 回合**：
  - 由服务端自主发起（`source: 'reactive'`），没有对应的 `POST /chat` 连接，全部事件通过 `ConversationEventBus` 经 `GET /events` 广播给该会话所有在线标签页；若当前无在线标签页，仍正常落库供下次打开读取。

### 2.3 共享契约扩展（`packages/shared`）

仅把跨前后端通信的 DTO 与事件类型放入 `packages/shared`，单模块内部类型留在本模块：

1. **`packages/shared/src/models.ts`**：
   - 新增 `ReactiveFollowupMode = 'off' | 'done-only' | 'all'`。
   - `PublicSettings` / `UpdateSettingsInput` 增加 `reactiveFollowup: ReactiveFollowupMode`（默认 `'done-only'`）。
   - `ChatRequestInput` 增加可选 `clientTurnId?: string`。
   - `GenerationRunDto` 增加可选瞬时实时字段（供 `GET /api/conversations/:id` 直接合入活跃任务内存态，消除刷新首帧空白）：
     - `queuePosition?: number`
     - `progress?: RunProgress`
     - `previewSeq?: number`
   - `ConversationDetailDto` 增加 `activeTurn?: { turnId: string; source: 'user' | 'reactive' } | null`。
2. **`packages/shared/src/events.ts`**：
   - 所有回合级 `AtelierSseEvent` 成员增加可选 `turnId?: string`；`turn_start` 扩展 `source?: 'user' | 'reactive'`，且 `userMessage?: MessageDto | null`（Reactive 回合可传递 `NoticePart` 消息或 `null`）。
   - 新增常驻流事件成员：
     - `{ type: 'connected'; conversationId: string; activeTurn?: { turnId: string; source: 'user' | 'reactive' } | null }`
     - `{ type: 'run_updated'; conversationId: string; run: RunStatusDto; previewDropped?: boolean }`
     - `{ type: 'followup_queued'; conversationId: string; pendingCount: number }`
3. **`packages/shared/src/messages.ts`**：
   - 新增 `NoticePart = { type: 'notice'; text: string }` 并入 `MessagePart` 联合类型，用于落库 Reactive 唤醒通知，与真人输入明确区分。

### 2.4 `@cwb/core` 接线：彻底隔离本机 `settings.json` toggles 并原生复用 `done-only`

经核实 `agent-comfyui-workbench-core@0.11.3` 源码：
- `createStandaloneRuntime()` 内部会把 `runWait` 与 `notifyMode` 绑定到 `readToggles(path.join(pluginDir, 'settings.json'))`，其优先级**高于** `overrides`。若用户曾用插件面板配置过 `notifyMode: 'off'` 或 `runWait: 'sync'`，`overrides` 会被静默覆盖。
- `ToolExec.deliverNotice` 签名仅为 `(text: string) => void`，不携带 `promptId` 或 `ok` 字段，单靠解析中文文本无法可靠区分混合批次或失败场景。
- 而 `agent-comfyui-workbench-core/tools` 已官方导出 `createToolDepsFromDriver`、`runTool`、`rerunTool`、`runBatchTool`，其中 `CreateToolDepsOptions` 原生支持函数回调 `runWait: () => 'async' | 'sync'` 与 `notifyMode: () => NotifyMode`。

**最终接线方案**：
1. `SettingsService` 维护同步内存缓存 `cachedReactiveFollowup: ReactiveFollowupMode`（在 `OnModuleInit` 与每次 `update()` 时同步刷新），暴露 `getReactiveFollowupSync(): ReactiveFollowupMode`。
2. `WorkbenchService` 在初始化 `runtime = createStandaloneRuntime(...)` 后，使用 `createToolDepsFromDriver(runtime.driver, { workflowsDir: runtime.workflowsDir, outputDir: runtime.outputDir, uploadsDir: () => runtime.uploadsDir, client: runtime.client, index: runtime.index, runs: runtime.runs, skillGate: runtime.skillGate, materialRegistry: runtime.materialRegistry, logger, timeoutMs: runtime.settings.timeoutMs, pollIntervalMs: runtime.settings.pollIntervalMs, runWaitMaxMs: runtime.settings.runWaitMaxMs, progressStream: () => runtime.settings.progressStream, workflowSkillGate: () => runtime.settings.workflowSkillGate, runWait: () => 'async', notifyMode: () => this.settings.getReactiveFollowupSync() })` 重新实例化 `runTool`、`rerunTool`、`runBatchTool`，替换 `runtime.tools` 中的同名 3 个出图工具（必须透传 `progressStream` / `timeoutMs` / `pollIntervalMs` / `runWaitMaxMs` / `workflowSkillGate`，避免静默关闭 `/ws` 采样进度与潜空间预览）。
3. **收益**：
   - 100% 隔离本机 `~/.dsh-comfyui-workbench/settings.json` 的 `toggles` 污染；
   - 100% 复用 `@cwb/core` 原生精准的 `done-only` / `all` / `off` 判定（包含单图与 `BatchCollector` 混合批次）；
   - 用户在「模型与环境设置」切换 `reactiveFollowup` 立即生效，无需重启服务。
4. **0-token 重跑严格静默**：`RunSyncService.rerunFromRun()`（`POST /api/runs/:promptId/rerun`）调用 `comfyui_rerun` 时**不传入 `deliverNotice`**，仅通过 `run_registered` + `run_updated` 实时刷新卡片，绝不额外消耗 LLM token。

### 2.5 `RunSyncService` 时序竞态闭合与高频事件节流

1. **解决 `spec.execute()` 先于 `INSERT INTO generation_runs` 的同步事件竞态**：
   - 在 `AgentLoopService` 调用 `spec.execute` 前（以及 `rerunFromRun` 调用工具前），先调用 `runSync.registerCallConversation(callId, conversationId)` 预登记 `callId -> conversationId`（带容量上限与结束后清理）。
   - `RunSyncService` 收到 `RunRegistry` 的 `submit` / `update` 事件时，即使 PG 尚未插入该行，也可通过 `record.callId` 立即解析 `conversationId` 并缓存 `promptId -> conversationId`，确保早期事件不丢失。
   - `AgentLoopService` 与 `rerunFromRun` 完成 `INSERT INTO generation_runs` 后，立即调用 `await runSync.onRunRegistered(promptId, conversationId)`：写入 `promptToConversation` 缓存、立刻以内存最新 `RunRecord` 执行一次 `syncPromptFromMem`（收敛可能已完成的 `artifacts`/`error`/`state`），并广播一次最新 `run_updated` 快照。
   - `rerunFromRun` 落库后必须经 `ConversationEventBus` 广播完整的 `run_registered`（`GenerationRunDto`，含 `submittedAt`），确保同会话其他标签页的 `ChatTimeline` 安全渲染 `standaloneRuns` 而不崩溃。
2. **高频进度与潜空间预览零 DB 扇出**：
   - `submit` / `update` 中若 `state` / `artifacts` / `error` / `finishedAt` 变化：串行更新 PG 并立即发布 `run_updated`；
   - 纯 `progress` / `queuePosition` 变化：**不写 PG**，按 `promptId` 做 150ms 尾随节流发布 `run_updated`；
   - `preview` 事件：**不写 PG**，按 `promptId` 做 250ms 尾随节流发布带最新 `previewSeq` 的 `run_updated`；
   - `preview_dropped` 事件：**不写 PG**，立即发布 `{ type: 'run_updated', conversationId, run: { promptId, state, ... }, previewDropped: true }`（终态清除预览时同步冲刷掉旧预览帧）。

### 2.6 Reactive 唤醒回合的互斥、防风暴、防套娃与协议兼容

1. **锁与删除/释放时序（闭合 TOCTOU 与乱序）**：
   - `ConversationTurnLock` 扩展维护活跃回合信息 `{ turnId, source, abortController }`，提供 `tryAcquire(conversationId, meta)`、`getActiveTurn(conversationId)`、`abort(conversationId)`、`onRelease(listener)`。
   - `DELETE /api/conversations/:id` 改为**先 `tryAcquire(id)`（失败返回 409）→ 调用 `followupQueue.discard(id)` 清空待唤醒队列与防抖定时器 → 执行 DB 删除 → `finally` 释放锁**，彻底消除 `isLocked()` 与 `db.delete()` 之间的 TOCTOU 竞态。
   - `AgentLoopService` 的 `finally` 块必须保证 **`emitTerminal(...)` 先于 `releaseLock()` 执行**，且 `FollowupQueueService` 在 `onRelease` 回调中通过 `queueMicrotask`（或短防抖）异步排空，确保上一回合 `turn_end` 永远先于 Reactive 回合 `turn_start` 发出。
2. **多通知合并与生命周期清理**：
   - `FollowupQueueService` 收到 `deliverNotice(text)` 时先按会话暂存并启动 300ms 防抖合并窗口；若会话正忙，入队等待 `onRelease` 后合并排空（单会话队列上限 20 条，超限折叠计数）。
   - 出队前查库确认会话仍存在；若不存在直接丢弃。
   - `FollowupQueueService` 实现 `OnModuleDestroy`，退出时清理全部定时器、清空队列并中止活跃 Reactive `AbortController`。
3. **只读白名单与防套娃熔断**：
   - Reactive 回合**不通过 `createTurnToolSession(allTools)` 暴露动态挂载**，而是直接传入严格只读白名单工具子集（仅 `comfyui_runs`、`comfyui_workflow`、`comfyui_doctor`，不含 `atelier_enable_tools`），且在执行期二次校验禁止任何非白名单工具；`maxToolSteps = 2`；附加 `reactive` 系统指令（简评结果、参数摘要与下一步建议，严禁自行提交新图）；禁止触发 `deriveTitle` 自动改写会话标题。
4. **`NoticePart` 跨模型协议兼容（防连续 `user` 轮次触发 400 永久损坏会话）**：
   - Reactive 回合落库一条 `role: 'user'`、包含 `{ type: 'notice', text }` 的触发消息，前端 `ChatTimeline` 渲染为轻量居中事件分隔条而非用户气泡。
   - **`DeepSeekAdapter` (`buildDeepSeekMessages`) 与 `GeminiAdapter` (`buildGeminiContents`) 必须实现连续 `user` 消息合并**：
     - DeepSeek：将 `NoticePart` 映射为 `[后台任务通知]\n${part.text}`，若相邻两条均为 `role: 'user'`，合并为单条 `user`（文本以 `\n\n` 连接）；
     - Gemini：将 `NoticePart` 映射为 `{ text: '[后台任务通知]\n...' }`，若上一条也是普通 `role: 'user'`（非纯 `functionResponse` 块或兼容拼接），将其 `parts` 合并进上一条 `user` 的 `parts` 数组，确保绝不向 `deepseek-reasoner` 或 Gemini 发送非法连续 `user` 序列。

### 2.7 `GET /events` 的安全边界、停机清理与连接上限

- **P0 本地安全**：沿用全局 `http-security.ts` 的 `127.0.0.1` 绑定与 `Origin`/`Host` 校验（跨源 `EventSource` 自动携带 `Origin`，会被精准拦截）；`GET /api/conversations/:id/events` 先做 UUID 格式校验再查库（非法 ID 返回 400/404 JSON，避免 PG `22P02` 报 500）。
- **优雅停机防 E2E 挂死**：`ConversationEventBus` 实现 `OnModuleDestroy`，主动清理所有 25s 心跳定时器并对所有活跃 SSE `Response` 执行 `res.end()`，保证 `app.close()` 与本地 `Ctrl+C` 秒退。
- **HTTP/1.1 并发连接保护**：
  - 响应头设置 `Content-Type: text/event-stream; charset=utf-8`、`Cache-Control: no-cache, no-transform`、`Connection: keep-alive`、`X-Accel-Buffering: no`。
  - 服务端限制单会话最大并发订阅数（如 8）与全局最大订阅数（如 32），超限时按 FIFO 关闭最老空闲连接或返回 429；前端在 `beforeunload` 主动调用 `eventSource.close()` 释放浏览器 6 连接池。

---

## 三、任务拆解与实施顺序（Tasks 1 → 6）

严格遵守 `AGENTS.md` 单文件 ≤ 500 行（0 ESLint warning）与前端 `features/<domain>/` 边界规范；对当前已接近 500 行的文件（`run-sync.service.ts` 500 行、`agent-loop.service.ts` 455 行、`App.tsx` 439 行）**前置拆分**后再叠加新能力。

### Task 1：共享契约与 `SettingsService` 扩展
- **改动范围**：
  - `packages/shared/src/models.ts`：新增 `ReactiveFollowupMode`、`PublicSettings.reactiveFollowup`、`UpdateSettingsInput.reactiveFollowup`、`ChatRequestInput.clientTurnId`、`GenerationRunDto` 可选实时字段（`queuePosition`/`progress`/`previewSeq`）、`ConversationDetailDto.activeTurn`。
  - `packages/shared/src/events.ts`：回合级事件补充 `turnId?: string`、`turn_start` 补充 `source?: 'user' | 'reactive'`，新增 `connected` / `run_updated` / `followup_queued`。
  - `packages/shared/src/messages.ts`：新增 `NoticePart` 并入 `MessagePart`。
  - `apps/server/src/settings/settings.service.ts`：持久化并解析 `reactiveFollowup`（默认 `'done-only'`，环境变量 `REACTIVE_FOLLOWUP` 兜底），实现 `OnModuleInit` 初始化内存缓存并提供 `getReactiveFollowupSync()`。
- **验收标准**：`pnpm typecheck` 通过；新增 `reactiveFollowup` 读写与同步缓存单测。

### Task 2：`@Global() EventsModule`、常驻 SSE 端点与统一 Abort 端点
- **改动范围**：
  - 新增 `apps/server/src/events/conversation-event-bus.service.ts` & `apps/server/src/events/events.module.ts`（在 `AppModule` 导入）：
    - `subscribe(conversationId, res)` / `publish(conversationId, event)` / `subscriberCount(conversationId)`；
    - 内置 25s `: ping\n\n` 心跳、连接数上限保护、`OnModuleDestroy` 主动 `res.end()` + 清定时器。
  - `apps/server/src/chat/chat.controller.ts`：
    - 新增 `GET /api/conversations/:id/events`（UUID 校验 → 存在性校验 404 → 打开 SSE → 发 `connected` 含 `activeTurn` → 注册到 `ConversationEventBus`）；
    - 新增 `POST /api/conversations/:id/abort`（调用 `ConversationTurnLock.abort(id)` 返回 `{ ok: true, aborted }`）。
  - `apps/server/src/chat/conversations.controller.ts`：
    - `GET /api/conversations/:id` 返回 `activeTurn`，并将 `WorkbenchService` 内存中的活跃 `progress` / `queuePosition` / `previewSeq` 合并进 `runs`；
    - `DELETE /api/conversations/:id` 改为先 `tryAcquire(id)`（409）+ 清理待唤醒队列 + 删除 + `finally` 释放锁。
- **验收标准**：E2E 测试覆盖：非法 UUID / 不存在会话返回 404 JSON、建连收到 `connected`、多客户端同时收到广播、断开清理无泄漏、`app.close()` 携带活跃 SSE 连接不挂死、`Origin`/`Host` 安全测试全绿。

### Task 3：`RunSyncService` 拆分与零 DB 实时事件扇出
- **改动范围**：
  - **前置拆分**：将 `run-sync.service.ts`（当前 500 行）按正交职责拆出 `apps/server/src/workbench/run-actions.service.ts`（承载 `recheckRun`、`cancelRun`、`rerunFromRun`）或 `run-event-projector.ts`，确保每个文件 ≤ 400 行。
  - 实现 `registerCallConversation(callId, conversationId)`、`onRunRegistered(promptId, conversationId)` 与有界 `promptToConversation` 缓存（上限 1000）。
  - 订阅 `RunRegistry.subscribe()` 处理 `submit` / `update` / `preview` / `preview_dropped`：
    - 状态/产物/错误变更：写 PG + 立即发布 `run_updated`；
    - 纯 `progress`/`queuePosition`（150ms 节流）、`preview`（250ms 节流）、`preview_dropped`（立即发布 `previewDropped: true`）：**不写 PG**，直接发布 `run_updated`。
  - `rerunFromRun` 落库后发布完整 `run_registered`（`GenerationRunDto`）并调用 `onRunRegistered`；`cancelRun` / `recheckRun` 状态变更后发布 `run_updated`。
- **验收标准**：单测覆盖：先 `submit` 后 `INSERT` 竞态不丢状态/产物、`preview` 与 `progress` 不触发 PG UPDATE、`preview_dropped` 立即推送、`rerunFromRun` 广播完整 `run_registered` 且不传 `deliverNotice`。

### Task 4：`WorkbenchService` 隔离 toggles + `FollowupQueueService` + `AgentLoopService` 响应式唤醒
- **改动范围**：
  - **前置拆分**：将 `agent-loop.service.ts`（当前 455 行）拆出 `apps/server/src/agent/agent-prompts.ts`（`buildSystemPrompt`、`buildReactiveSystemPrompt`、`deriveTitle`、`sanitizeHistoryImages`），保证拆分后各文件 ≤ 450 行。
  - `apps/server/src/workbench/workbench.service.ts`：注入 `SettingsService`，用 `createToolDepsFromDriver` 重新实例化 `runTool` / `rerunTool` / `runBatchTool`（`runWait: () => 'async'`、`notifyMode: () => this.settings.getReactiveFollowupSync()`）替换 `runtime.tools` 中同名 3 工具。
  - `apps/server/src/agent/conversation-turn-lock.service.ts`：记录活跃回合 `{ turnId, source, abortController }`，提供 `getActiveTurn`、`abort`、`onRelease`。
  - 新增 `apps/server/src/agent/followup-queue.service.ts`：
    - 暴露 `registerRunner(fn)`（单向无环）、`enqueue(conversationId, text)`、`discard(conversationId)`、`OnModuleDestroy`；
    - 300ms 防抖合并 + 监听 `onRelease` 经微任务/短延迟异步排空 + 队列上限 20 折叠 + 出队前查库确认会话存在。
  - `apps/server/src/agent/agent-loop.service.ts`：
    - `onModuleInit()` 向 `FollowupQueueService` 注册 `runReactiveTurn`；
    - `runTurn` 采纳 `input.clientTurnId`、所有回合事件附带 `turnId` 并镜像至 `ConversationEventBus`、调用工具前预登记 `callId`、插入 `generation_runs` 后调 `runSync.onRunRegistered`、`spec.execute` 传入 `deliverNotice: text => this.followupQueue.enqueue(conversationId, text)`、`finally` 确保先 `emitTerminal` 再 `releaseLock()`；
    - 新增 `runReactiveTurn(conversationId, noticeText)`：抢锁 → 落库 `NoticePart` → 只读白名单工具（无 `atelier_enable_tools`、执行期二次拦截、`maxToolSteps = 2`）→ 推送全量事件至 `ConversationEventBus` → 不改写会话标题。
  - `apps/server/src/llm/deepseek.adapter.ts` & `apps/server/src/llm/gemini.adapter.ts`：映射 `NoticePart` 并实现**连续 `user` 消息合并**。
- **验收标准**：服务端集成测试覆盖：
  1. 本机 `settings.json` 写 `notifyMode: 'off'` / `runWait: 'sync'` 时，Atelier 仍严格按自身 `reactiveFollowup` 与 `async` 运行；
  2. 空闲时 `deliverNotice` 触发 Reactive 回合推流并落库；忙碌时 3 条通知合并为 1 次 Reactive 回合且 `turn_start` 严格晚于上一回合 `turn_end`；
  3. `reactiveFollowup = 'off'` 静默；`'done-only'` 失败不唤醒；
  4. Reactive 回合内尝试调用 `comfyui_run` 被白名单硬拦截；
  5. `POST /api/conversations/:id/abort` 可中止进行中的 Reactive 回合；
  6. `DELETE` 409 与 `FollowupQueue` 并发无 FK 报错，删除后队列被丢弃；
  7. 用户回合中途 abort 后立即来 `deliverNotice` → DeepSeek / Gemini 序列化无连续 `user` 消息；
  8. `reconcileOnStartup` 不触发任何 Reactive 回合。

### Task 5：前端常驻 SSE、卡片零轮询与多标签页/Reactive UI
- **改动范围**：
  - **前置拆分**：为防止 `apps/web/src/App.tsx`（当前 439 行）超 500 行，将常驻 SSE 订阅、断线重连快照对齐、`liveStatusByPromptId` 与远端/Reactive 流事件分发收口在 `apps/web/src/features/chat/useConversationEvents.ts`。
  - `apps/web/src/api/client.ts`：新增 `abortConversationTurn(conversationId)`、`conversationEventsUrl(conversationId)`。
  - `apps/web/src/features/chat/useConversationEvents.ts`：
    - 使用 `EventSource` 订阅活跃会话的 `/api/conversations/:id/events`（`beforeunload` 主动 `close()`）；
    - 维护 `connectionState: 'connecting' | 'open' | 'degraded'`，断线后指数退避重连，重连成功拉取一次 `api.getConversation(activeId)` 对齐消息与任务状态；
    - 收到 `connected` 且 `activeTurn` 非空时（如页面刷新时服务端仍在生成），将 `useConversationStreams` 置为远端进行中态（锁定发送框、启用「停止」按钮）；
    - 收到 `run_updated`：更新 `liveStatusByPromptId`（合并时保留已有 `starred`/`workflowId`/`vars`，若 `previewDropped === true` 显式清 `previewSeq: undefined`）并同步终态到 `runsByPromptId`；
    - 收到 `run_registered`：写入 `runsByPromptId`（确保跨标签页 `rerun` 立即出现卡片）；
    - 收到非本标签页 `ownTurnIds` 的回合事件（Reactive 或其他标签页用户回合）：驱动 `useConversationStreams` 流式渲染并按 `msg.id` 幂等追加 `message_committed`。
  - `apps/web/src/features/runs/GenerationRunCard.tsx`：
    - 接收可选 `liveStatus?: RunStatusDto` 与 `sseConnected?: boolean`；
    - 初始 `status` 同时消费 `initialRun` 中已合入的 `progress` / `queuePosition` / `previewSeq`；
    - `sseConnected === true` 时关闭定时 HTTP 轮询，直接响应 `liveStatus` 推送；`sseConnected === false` 时自动回退到原有退避轮询兜底。
  - `apps/web/src/features/chat/ChatTimeline.tsx`：对含 `NoticePart` 的消息渲染为轻量居中事件分隔条（「后台出图已完成 · 助手自动汇报」）。
  - `apps/web/src/features/settings/SettingsModal.tsx`：在高级选项区增加「后台出图完成后自动汇报」（`仅成功时（推荐）` / `成功与失败均汇报` / `关闭`）。
  - `apps/web/src/App.tsx`：发送时生成 `clientTurnId` 记入 `ownTurnIds`；点击「停止」时同时中止本地 `AbortController` 并调用 `api.abortConversationTurn(activeId)`。
- **验收标准**：前端 Vitest 单测覆盖：
  - `GenerationRunCard`：`sseConnected=true` 不发轮询请求、收到 `liveStatus` 立即更新、`previewDropped=true` 卸下潜空间预览、保留乐观 `starred`、`sseConnected=false` 回退轮询；
  - `useConversationEvents`：同标签页 `clientTurnId` 不重复渲染、Reactive 回合正常流式展示并提交、断线重连拉快照恢复；
  - `SettingsModal`：展示并保存 `reactiveFollowup`。

### Task 6：架构图同步、文档更新与全量门禁验收
- **改动范围**：
  - 更新 [doc/diagrams/](./diagrams/)（补充常驻 SSE 与 `FollowupQueue` 唤醒流转图）与 [AGENTS.md](../AGENTS.md)（补充 M2 调度铁律与 `EventsModule` 目录说明）。
  - 运行 `pnpm check`（`lint` + `typecheck` + `test` + `build`），确认 **0 error、0 warning**。
  - 实机端到端验收清单：
    1. 发送生图请求 → `comfyui_run` 异步秒回 → 聊天框立刻解锁可继续对话；
    2. 观察卡片进度与实时潜空间帧通过 `/events` 零轮询更新（Network 面板无高频 `/status` 轮询）；
    3. 成图落盘后 1 秒内助手自动触发简评汇报（且不重复提交新图）；
    4. 两个浏览器标签页同时打开同一会话，状态、重跑卡片与消息实时同步；
    5. 汇报生成中途点「停止」，立即中止 Reactive 回合；刷新页面时若回合仍在进行，能恢复进行中态并可停止；
    6. 设置页切为「关闭」后再次出图，卡片仍实时出图，但不再自动唤醒 LLM 汇报。
