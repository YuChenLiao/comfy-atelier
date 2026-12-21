# M5-A 实施方案：多工作流接力编排（`Draft → Pick → Refine/Upscale`）

> 状态：已完成（已通过架构子代理评审与全量门禁验收）
> 范围：`packages/shared` + `apps/server`（`PipelinesModule`、`RunSyncService`、`AgentModule`、`ChatModule`）+ `apps/web`（`features/pipelines` + `features/chat`）

---

## 1. 目标与核心交互

支持用户一句话（或 API）触发三阶段多工作流接力流水线：
1. **Draft（抽样阶段）**：调用 `comfyui_run_batch`（`draftCount > 1`）或 `comfyui_run`（`draftCount === 1`）异步生成 1–8 张候选图；自动识别工作流种子槽位并注入独立随机种子，避免生成重复图。
2. **Pick（挑图阶段）**：
   - `manual`：Draft 全部收敛后暂停在 `awaiting_pick`，用户在聊天流内的 `PipelineCard` 点选候选图；
   - `auto_vlm`：自动对所有成功候选图调用两级视觉审图（`VlmCritiqueService`），选出最高分且非程序废图者自动推进；若 VLM 全部降级或全为废图，优雅回落到 `awaiting_pick` 交由用户决策。
3. **Refine / Upscale（用户可自选双模式精修）**：
   - `deterministic`（预设工作流直跑）：自动探测目标工作流 `type === 'image'` 槽位（严禁误选 `mask`），按 `refineSurface.inputs` 交集继承 Sidecar 提示词，强制最后注入 `[imageVarKey]: pickedPath`，零 LLM 消耗直接提交精修/超分任务；
   - `agent`（交由 Agent 决策精修）：通过 `PipelineAgentBridge` 回调（零 NestJS 循环依赖）在 `ConversationTurnLock` 保护下触发完整工具集的 `runPipelineRefineTurn`，携带选中图 `AssetRefPart` 与用户补充指令交由 Agent 自由选流、改词、提交精修并自动挂回 `refinePromptId`。
   - **两种模式建单时可预设，且在 Pick 阶段推进前仍可由用户随时切换。**

---

## 2. 状态机与数据模型

- 状态：`drafting` → `scoring`（仅 `auto_vlm`）→ `awaiting_pick` → `refining` → `done` | `failed` | `cancelled`
- PG 表 `pipeline_runs`：持久化 `conversation_id`（FK cascade）、`title`、`status`、`pick_mode`、`draft_workflow_id`、`draft_count`、`draft_vars`、`draft_prompt_ids`、`candidates`、`picked_prompt_id`、`picked_artifact_index`、`picked_asset_id`、`picked_path`、`refine_config`、`refine_prompt_id`、`refine_artifacts`、`error`、`created_at`、`updated_at`、`finished_at`，并建索引 `(conversation_id, created_at DESC)`。
- SSE 事件：新增 `{ type: 'pipeline_updated', conversationId, pipeline }`。

---

## 3. 子代理评审收敛的关键红线

1. **`SkillReadGate` 隔离适配**：服务端确定性提交使用独立 `sessionId = "pipeline:" + pipelineId` 标记工作流已读并传 `skillAck`，既不触发 `workflow_skill_unread`，也不污染主对话的 `SkillReadGate`。
2. **`comfyui_run_batch` 契约与未知变量防护**：显式构造 `runs: Array<{ vars }>` 并仅在存在种子槽位时注入随机种子；确定性精修合并 Sidecar 提示词严格与 `refineSurface.inputs` 取交集。
3. **路径与资产安全**：校验所有 UUID；对 `draftVars` / `refineVars` 中 `image`/`mask`/`audio` 槽位内的本地路径强制 `workbench.isAuthorizedPath`；`advancePipeline` 校验 `pickedPromptId ∈ draftPromptIds` 并复用 `resolveAuthorizedRunArtifactImage`，且 `[imageVarKey]: pickedPath` 始终最后合并。
4. **`RunSyncService.onRunSettled` 全路径与竞态防护**：覆盖 `applyMemToRow`、`onRunRegistered`、`executeCancelRun`、`executeInterruptRunningRuns`、`reconcileOnStartup` 五条路径（不要求 `artifacts.length > 0`）；先写 `pipeline_runs` 再 `upsertAndRegisterRun` 并立刻串行对账；`whenStartupReconciled()` 保证重启恢复顺序。
5. **模块边界与 500 行门禁**：`runPipelineRefineTurn` 抽离至独立文件 `apps/server/src/agent/pipeline-refine-turn.ts`；前端新建独立业务域 `apps/web/src/features/pipelines/` 并仅经 `index.ts` 导出；`ChatTimeline` 将 `pipeline.draftPromptIds` 与 `pipeline.refinePromptId` 纳入 `renderedPromptIds` 杜绝重复渲染。

---

## 4. 验收清单

- [x] 后端 `apps/server/test/pipelines.test.ts`：覆盖 `manual+deterministic`、`manual+agent`（含 409 忙锁与未提交回退）、`auto_vlm`（含 VLM 降级回退）、部分 Draft 失败、安全越权拒绝、取消中断 `scoring` 与重启自愈。
- [x] 前端 `apps/web/src/features/pipelines/PipelineCard.test.tsx`：覆盖三步进度条、选图、双模式切换提交与取消。
- [x] 全量门禁 `pnpm check` 绿灯（0 errors / 0 warnings）。
