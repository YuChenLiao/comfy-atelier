# M5-C 实施方案：零环 DAG 门禁 + 分阶段 LLM 采样编排 + 双模 PG 原生任务队列 + 优雅退出

> 状态：已完成（已通过架构子代理源码级评审）
> 范围：`scripts/check-dag.mjs` + `packages/shared` + `apps/server`（`llm-sampling`、`JobsModule`、4 阶段优雅退出）+ `apps/web`（右上角 `ActivityOverviewPopover`、采样策略设置）

---

## 1. 四大核心支柱

1. **零环 DAG 架构门禁（`scripts/check-dag.mjs`）**
   - 清理全仓 1 处共享类型环（`compute.ts <-> models.ts`）与 4 处后端域间工具错位引用（提升 `llm-target.ts`、`media-utils.ts` 至 `apps/server/src/` 根叶子层，迁移 `buildSystemPrompt` 至 `prompts/core-system-prompt.ts`）；
   - 基于仓内已有 `typescript` AST 零新增依赖检查文件级（含 `import type`）、后端域级与前端 Feature 级循环依赖，接入 `pnpm dag`、`pnpm check` 与 `.githooks/pre-commit`。
2. **分阶段 LLM 采样参数自动编排（默认 `auto`）**
   - `LlmSamplingPreset`：`auto | precise | balanced | creative | provider_default`（默认 `auto`）；
   - 零 KV-Cache 破坏：不改 `systemPrompt` / `tools` / `history`，仅在单次请求体按当前阶段（`orchestrate` / `prompt_craft` / `summarize` / `refine` / `reactive`）注入 `temperature` / `top_p`（Gemini `topP`）；
   - 锚定正则跳过推理模型（`deepseek-reasoner`、`o1`/`o3`/`o4`/`r1`），`DeepSeekAdapter` 增加 400/422 采样参数降级缓存（单次读取 `res.text()`，仅命中 `/(temperature|top_p|top-p)/i` 才触发，与 `visionUnsupportedCache` 互不污染）。
3. **双模 PG 原生 `background_jobs` 队列 + 右上角「概览」浮层**
   - `background_jobs` 表 100% 兼容 PGlite 与外部 PostgreSQL；部分唯一索引仅建在 `status = 'queued'`，原子抢占（`FOR UPDATE SKIP LOCKED` + `kind IN (...)`）叠加 `NOT EXISTS (running 同 dedupe_key)`，既单飞又绝不丢弃运行期间到来的并发新变更；
   - 接入 `rag_sync`（增量/启动知识库同步，透传 `AbortSignal` 与错误重抛）与 `run_reconcile`（重启后 24 小时内未确认任务退避核对）；
   - 聊天顶栏右上角新增「概览」浮层（`ActivityOverviewPopover`），展示当前会话活跃任务/流水线/记忆提案/采样策略与后台任务队列实时状态、重试和取消操作。
4. **严格对齐 NestJS 4 阶段的有序优雅退出**
   - Phase 1（`onModuleDestroy`）：停止接单、中止并排空活跃回合（`ConversationTurnLock` 禁止关机期触发 `releaseListeners`）、无惩罚归还本机 `background_jobs`、排空 `PipelinesService` / `RunSyncService`、关闭全部 SSE 连接；
   - Phase 2（`beforeApplicationShutdown`）：释放 `RagIngestionService` 手动同步、`WorkbenchService.disposeRuntime()`、`EmbeddingService.dispose()`；
   - Phase 3（`dispose`）：NestJS 毫秒级关闭 HTTP Server；
   - Phase 4（`onApplicationShutdown`）：`DatabaseModule` 最后关闭 PGlite / PG 连接池，`main.ts` 挂接 `.unref()` 12s 强退兜底。

---

## 2. 验收清单

- [x] `pnpm dag` 0 环通过（文件级、后端域级、前端 Feature 级）。
- [x] `apps/server/test/llm-sampling.test.ts`：覆盖分阶段分类优先级、推理模型省略、DeepSeek 400 采样降级与缓存。
- [x] `apps/server/test/background-jobs.test.ts`：覆盖真实 PGlite 原子抢占、同键运行期排队不丢、退避重试/死信、过期租约回收、取消防覆盖、关机无惩罚归还与 `ConversationTurnLock` 关机排空。
- [x] `apps/web/src/features/layout/ActivityOverviewPopover.test.tsx`：覆盖右上角概览按钮、会话摘要、后台队列展示、重试/取消与采样策略设置。
- [x] 全量门禁 `pnpm check` 绿灯（0 ESLint errors/warnings、0 DAG cycles、3/3 typecheck、全量测试与构建通过）。
