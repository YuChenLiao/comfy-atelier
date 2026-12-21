# M4-B 执行计划：X/Y 批次挑图网格与双图并排对比

> 本文档记录 M4-B 的模块设计、状态一致性修复、交互闭环与验收标准。  
> M4-B 聚焦于 `comfyui_run_batch` 产出的多图对比、挑图与引用闭环，零数据库 Schema 变更、零 `packages/shared` 膨胀。

---

## 一、核心目标

1. **自动识别 2D X/Y 矩阵 vs 平铺对比网格（`batch-grid.ts`）**
   - 直接复用 PG `messages.parts` 中持久化的 `tool_call.args`（`grid` / `runs` / `vars`）与 `tool_result.result.results[]`，兼容历史记录与上下文折叠。
   - 严格对齐 `@cwb/core` 语义：仅当未传 `runs[]`、未中止、`grid` 恰好 2 维且两轴长度 `>= 2` 且 `rows × cols === slots.length` 时启用 X/Y 矩阵（行主序 `k0 × k1`），支持「矩阵 / 网格」切换与「转置 X/Y」；其余情况（1D / 3D+ `grid`、中止后的稀疏 `index`、`runs[]`）自动走 2/3/4 列平铺网格。
   - 对提交失败（`ok: false`）槽位从 `tool_call.args` 还原预期参数并在原位渲染，保持矩阵坐标对齐；同时覆盖全败批次（0 `promptIds`）与同步模式提交后异常的 `promptIds` 对账。
   - `computeBatchVarDiffs` 自动抽离全批共用参数（折叠进顶部复用 `RunParamsPanel`）与逐格差异 Diff Chips（含多工作流差异、超长提示词截断）。
2. **协调式批量状态与 SSE 重连一致性（`useBatchRunStatuses.ts` + `useConversationEvents.ts`）**
   - 修复 `useConversationEvents` 在 SSE 重连时未清空旧 `liveStatusByPromptId` 导致已完成任务回退为 `running` 的竞态。
   - 整批共用单个断线兜底轮询定时器（400ms 宽限期、并发 `<= 4`、单条 404 隔离、指数退避），并强制客户端状态单调合并与 `runsByPromptId.starred` 权威源。
   - `cancelAllActive` 严格先取消 `queued`（逆序）再取消 `running`，防止取消运行中任务触发 ComfyUI 队列顺延。
3. **挑图交互闭环（`BatchGridCard` / `BatchGridCell` / `BatchCompareModal` / `ArtifactLightbox`）**
   - 外层采用 `overflow-clip` 确保底部粘性 Pick Bar 正常生效，支持多选「加入对话 (@引用)」、「批量收藏」、「清空选择」，恰好选中 2 张图片时亮起「双图对比」并排弹层（含纯差异参数对照表与一键选用）。
   - `ArtifactLightbox` 增强批次 `←`/`→` 键盘与按钮翻页（实时解析最新 `runsByPromptId` + `liveStatusByPromptId`，翻页后星标不陈旧），并补齐 `run` 模式「加入对话（引用参数）」。
   - `ComposerHandle` 新增原子 `addAssetRefs(assets)` 返回 `{ added, skippedDuplicate, skippedLimit }`；`resolveRunArtifactsToAssets` 对 `done` 后后台 `ingestFromRun` 竞态做 2 次轻量退避重试（250ms / 500ms）。
   - `ChatTimeline` 抽出 `ToolMessageBlock.tsx` 按 `ToolResultPart` 粒度分发渲染，确保单文件体积远低于 500 行 ESLint 红线。

---

## 二、新增 / 改造文件清单

| 模块 | 文件 | 职责 |
|---|---|---|
| Runs | `apps/web/src/features/runs/batch-grid.ts` | 批次解析、2D X/Y 矩阵识别、差异参数 Diff 与媒体类型推断 |
| Runs | `apps/web/src/features/runs/resolve-batch-assets.ts` | 批量 `promptId -> AssetItemDto` 并行解析与入库竞态重试 |
| Runs | `apps/web/src/features/runs/useBatchRunStatuses.ts` | 协调式批量状态合并、单定时器断线兜底轮询与 `queued` 优先批量取消 |
| Runs | `apps/web/src/features/runs/BatchGridCell.tsx` | 批次单格（ Diff 标签、实时潜空间预览、选框、失败原位展示、多图 `+N`） |
| Runs | `apps/web/src/features/runs/BatchGridCard.tsx` | X/Y 矩阵 / 平铺网格切换、转置、共用参数抽屉与底部粘性 Pick Bar |
| Runs | `apps/web/src/features/runs/BatchCompareModal.tsx` | 双图 1:1 并排对比与差异参数对照表 |
| Runs | `apps/web/src/features/runs/ArtifactLightbox.tsx` | 新增 `batchNav` 翻页与 `run` 模式 `@引用` |
| Chat | `apps/web/src/features/chat/ToolMessageBlock.tsx` | 按 `ToolResultPart` 分发渲染 RAG / 审图 / 批次网格 / 单卡 |
| Chat | `apps/web/src/features/chat/ChatTimeline.tsx` | 收集 `toolCallArgsById` 并委托 `ToolMessageBlock` 渲染 |
| Chat | `apps/web/src/features/chat/Composer.tsx` | 新增原子 `addAssetRefs` 与 8 引用上限反馈 |
| Chat | `apps/web/src/features/chat/useConversationEvents.ts` | SSE 重连时清空过期 `liveStatusByPromptId` |
| Shell | `apps/web/src/App.tsx` | 实时指针驱动的 `LightboxState` 与批量加入对话编排 |

---

## 三、验收标准

- `batch-grid.test.ts` & `BatchGridCard.test.tsx` 全绿，覆盖 2D 矩阵/转置、`runs` 覆盖 `grid`、3D 回退、中止稀疏索引、全败批次、多工作流、Pick Bar + 双图对比、`queued` 优先取消、SSE 重连防回退、400ms 轮询宽限、`ArtifactLightbox` 翻页与 `Composer` 8 上限。
- `pnpm check` 全绿（0 ESLint 错误/警告、全量 TypeScript、Server + Web 单测与构建全部通过）。
