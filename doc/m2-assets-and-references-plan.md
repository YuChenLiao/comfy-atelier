# 执行计划：可展开任务参数卡片 + PostgreSQL 资产库 + 结构化资产引用与原生查参工具

> 创建日期：2026-12-20（已通过独立架构评审子代理源码级审核并完成全部 P0/P1 修订定稿）
> 前置基线：M2 已收官（`master @ 7d97605`），具备 `ConversationEventBus` 常驻 SSE、零轮询卡片与 Reactive Agent Loop。
> 核心目标：
> 1. **`comfyui_run` / `comfyui_run_batch` 卡片可展开**：就地展示提示词与简略参数，无需每次进灯箱；
> 2. **PG 驱动的 Atelier 原生资产库**：彻底放弃 dsh 扫盘与「合并重复」妥协，以 PostgreSQL `assets` 表作为唯一元数据主源，自动入库 Atelier 新产出作品（不回填历史 dsh 遗留图）；重设计为**自适应不裁剪瀑布流 + 底部 5 按钮（复制图片、换种重跑、收藏、加入对话、移入回收站）+ `···` 更多菜单 + 右侧栏/宽屏切换**；
> 3. **结构化资产引用 + 原生按需查参工具**：点击「加入对话」以轻量引用芯片挂载到对话框与消息中，Agent 通过原生工具 `atelier_inspect_asset(assetId)` 按需拉取全量参数、提示词与底图路径。

---

## 一、数据模型与模块边界设计

### 1.1 PostgreSQL `assets` 表（`apps/server/src/database/schema.ts` & `database.module.ts`）

仅由 Atelier 自身新产出的作品（`comfyui_run` / `comfyui_run_batch` / `comfyui_rerun` 收敛至 `done` 时）自动写入，**不扫描 ComfyUI 原生 `output/`，不回填历史遗留图**：

```sql
CREATE TABLE IF NOT EXISTS assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  file_path text NOT NULL UNIQUE,
  file_name text NOT NULL,
  kind text NOT NULL DEFAULT 'image',          -- 'image' | 'video' | 'audio'
  mime text NOT NULL DEFAULT 'image/png',
  bytes integer,
  width integer,
  height integer,
  prompt_id text REFERENCES generation_runs(prompt_id) ON DELETE SET NULL,
  conversation_id uuid REFERENCES conversations(id) ON DELETE SET NULL,
  workflow_id text NOT NULL DEFAULT '',
  checkpoint text NOT NULL DEFAULT '',
  positive_prompt text NOT NULL DEFAULT '',
  negative_prompt text NOT NULL DEFAULT '',
  seed text NOT NULL DEFAULT '',
  vars jsonb NOT NULL DEFAULT '{}'::jsonb,
  favorite boolean NOT NULL DEFAULT false,
  trashed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_assets_active_created
  ON assets (trashed_at, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_assets_favorite
  ON assets (favorite, created_at DESC) WHERE trashed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_assets_workflow
  ON assets (workflow_id) WHERE trashed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_assets_prompt_id
  ON assets (prompt_id);
```

- **幂等入库**：`file_path` 设 `UNIQUE`，写入采用 `onConflictDoNothing({ target: assets.filePath })`，防止重复入库；
- **会话/运行解耦**：`prompt_id` 和 `conversation_id` 使用 `ON DELETE SET NULL`，删除旧会话不会误删资产库中已保存的作品；
- **收藏与 `generation_runs.starred` 一对多双向联动**：
  - 资产入库时继承对应 `generation_runs.starred`；
  - 对话卡片/灯箱切换星标（`POST /api/runs/:promptId/star`）时，同步更新该 `promptId` 下全部未进回收站的 `assets.favorite`；
  - 单条资产切换收藏（`POST /api/assets/:id/favorite`）时：若设为 `true` 且 `promptId` 非空，同步置 `generation_runs.starred = true`；若设为 `false` 且 `promptId` 非空，仅当同 `promptId` 下已无其他未进回收站的 `favorite = true` 资产时才将 `generation_runs.starred` 置为 `false`；
- **软删除回收站与安全物理清理**：
  - 移入回收站：仅设置 `trashed_at = now()`（不立即删物理文件，避免历史消息里的图片突然 404）；
  - 还原：置 `trashed_at = null`；
  - 永久删除（`DELETE /api/assets/:id` 强制要求 `trashed_at IS NOT NULL`；`DELETE /api/assets/trash` 清空回收站）：
    1. 先检查物理文件是否存在（`fs.existsSync`）：若存在，**必须先于删除原图之前** `fs.statSync(filePath)` 并计算 `thumbPathFor(filePath, stat)`；校验 `isAuthorizedPath(filePath)` 后再删除原图、对应 `sidecarPathOf(filePath)`（同校验授权目录）与缩略图，并调用 `forgetMeta(filePath)` 清理内存缓存；
    2. 若原图已在磁盘手工删除（`ENOENT`），不因 `isAuthorizedPath` 抛 403 卡死回收站：仅检查并清理残余 Sidecar，仍允许删除 DB 记录。

### 1.2 单向 NestJS 模块依赖图与生命周期时序（严禁循环依赖与 `forwardRef`）

```mermaid
flowchart TB
  DbMod["DatabaseModule (@Global)"]
  EvMod["EventsModule (@Global)\nConversationEventBus (含全局 broadcast)"]
  SetMod["SettingsModule (@Global)"]
  WbMod["WorkbenchModule (@Global)\nWorkbenchService · RunSyncService"]
  AstMod["AssetsModule (@Global)\nAssetsService · AssetsController"]
  AgMod["AgentModule\nAgentLoopService · FollowupQueueService"]
  ChatMod["ChatModule\nChatController · ConversationsController"]

  WbMod --> DbMod & SetMod & EvMod
  AstMod --> DbMod & WbMod & EvMod
  AgMod --> DbMod & SetMod & WbMod & AstMod & EvMod
  ChatMod --> DbMod & WbMod & AstMod & AgMod & EvMod
```

- **解耦 `RunSyncService` → `AssetsService` 写入方向（并闭合所有漏单竞态）**：
  1. `RunSyncService` 不注入 `AssetsService`，暴露 `onRunDone(listener: (row: typeof generationRuns.$inferSelect) => Promise<void>)`，由 `AssetsService.onModuleInit()` 注册入库回调。
  2. **启动期时序闭合**：将 `RunSyncService` 中的 `reconcileOnStartup()` 从 `onModuleInit()` 移至 `OnApplicationBootstrap.onApplicationBootstrap()`，确保 `AssetsService.onModuleInit()` 已完成 `onRunDone` 注册后再执行启动对账（同时保留 `reconcileOnStartup()` 公开方法兼容现有单测）。
  3. **初始即 `done` 漏单闭合**：
     - `applyMemToRow` 触发 `onRunDone` 时必须传入**更新后的最新行**（含 `nextState`/`nextArtifacts`/`nextFinishedAt`），而非更新前的旧 `row`；
     - `RunSyncService.onRunRegistered(promptId, conversationId)` 在同步内存后，只要 DB 行已处于 `state === 'done'` 且 `artifacts.length > 0`（无论 `changed` 为何、无论 `mem` 是否存在），都触发一次 `onRunDone(latestRow)`，由 `assets.file_path UNIQUE` + `onConflictDoNothing` 保证绝对幂等。
- **跨会话实时通知**：`ConversationEventBus` 新增 `broadcast(event: AtelierSseEvent)`（向所有在线 SSE 客户端推送），`AssetsService` 新资产入库后调用 `broadcast({ type: 'asset_created', conversationId, asset })`，确保用户在任意会话下右侧资产库都能无感出现新图。

### 1.3 共享契约扩展（`packages/shared`）

仅将前后端共享的 DTO 与事件放入 `packages/shared`：

1. **`packages/shared/src/models.ts`**：
   - `AssetKind = 'image' | 'video' | 'audio'`
   - `AssetAspectFilter = '' | 'landscape' | 'portrait' | 'square'`
   - `AssetItemDto`（含 `id`、`filePath`、`fileName`、`kind`、`mime`、`bytes`、`width`、`height`、`promptId`、`conversationId`、`workflowId`、`checkpoint`、`positivePrompt`、`negativePrompt`、`seed`、`vars`、`favorite`、`trashedAt`、`createdAt`）
   - `AssetListResponse`（`items: AssetItemDto[]`, `total: number`, `hasMore: boolean`, `workflows: string[]`, `checkpoints: string[]`）
   - `AssetInspectResult`（`atelier_inspect_asset` 与详情接口共享的完整参数结构）
2. **`packages/shared/src/messages.ts`**：
   - 新增 `AssetRefPart` 并入 `MessagePart`：
     ```ts
     export interface AssetRefPart {
       type: 'asset_ref'
       assetId: string
       path: string
       name: string
       mime: string
       kind: AssetKind
       workflowId?: string
       width?: number | null
       height?: number | null
       seed?: string
       promptSummary?: string
     }
     ```
   - `ChatRequestInput` 新增可选 `assetIds?: string[]`（严格延续 P0 安全红线：前端只传服务端签发的 `assetId` UUID，绝不传本地路径！）。
3. **`packages/shared/src/events.ts`**：
   - 新增 `{ type: 'asset_created'; conversationId: string | null; asset: AssetItemDto }`；
   - 同步在 `agent-loop.service.ts` 的 `stampTurnId` 豁免列表与前端 `useConversationEvents.ts` 中显式处理 `asset_created`（避免落入回合流事件）。

---

## 二、三大功能详细设计

### 2.1 `comfyui_run` / `comfyui_run_batch` 卡片可展开提示词与简略参数

- **文件拆分（守住 500 行门禁）**：
  - `apps/web/src/features/runs/run-params.ts`：纯参数提取辅助函数 `extractRunSummary(vars)`（识别正/负向提示词、核心简略胶囊：`width×height`、`seed`/`noise_seed`、`steps`、`cfg`、`sampler`/`scheduler`、`checkpoint`/`model`、`denoise`、`batch_size`，以及「其他参数」过滤超长字符串/嵌套对象）。
  - `apps/web/src/features/runs/RunParamsPanel.tsx`：独立展开面板子组件（正向提示词最多 3 行可展开全文 + 一键复制提示词、负向提示词弱化显示、简略参数胶囊条），避免当前 348 行的 `GenerationRunCard.tsx` 逼近 500 行。
- **`GenerationRunCard.tsx` 升级**：
  - 头部状态条右侧增加 **「参数 ▾ / ▴」** 折叠按钮（有有效 `vars` 时展示，默认折叠）；
  - 产物浮层新增 **「加入对话」** 按钮，仅透出回调 `onAddToChat?: (promptId: string, artifact: RunArtifact) => void`（零跨 feature 依赖），由顶层编排调用 `GET /api/assets/by-prompt/:promptId` 按 `filePath === artifact.path` 精确匹配出 `AssetItemDto` 后挂载到 `Composer`（若资产已移入回收站或不存在则给出清晰提示）。

### 2.2 PG 驱动的 Atelier 资产库（移植并重设计 `dsh` 画廊）

#### 后端接口（`AssetsController`，前缀 `/api/assets`）
**硬性路由与校验规范**：所有静态路由（`trash`、`trash/batch`、`by-prompt/:promptId`）必须声明在动态路由 `:id` **之前**；所有 `:id`、`conversationId`、批量 `ids` 统一做 UUID 格式校验（非法直接返回 `400 BadRequestException`，杜绝 PG `22P02` 500）。

1. `GET /api/assets`：纯 PG 查询非回收站资产（**绝不在列表循环内逐条读盘 `readMeta`**），支持 `q`、`workflow`、`checkpoint`、`aspect`、`favorite`、`kind`、`offset`、`limit`（默认 40，上限 120），同时返回 `workflows[]`、`checkpoints[]`。
2. `GET /api/assets/trash`：分页列出 `trashed_at IS NOT NULL` 回收站资产。
3. `DELETE /api/assets/trash`：清空回收站（逐条安全删物理文件 + Sidecar + 缩略图 + DB 行）。
4. `POST /api/assets/trash/batch`：批量移入回收站（校验 `ids` 为 UUID 数组）。
5. `GET /api/assets/by-prompt/:promptId`：返回该 `promptId` 关联的未进回收站 `AssetItemDto[]`（供 `GenerationRunCard` 点击「加入对话」解析 `assetId`）。
6. `GET /api/assets/:id`：返回单条资产详情（含按需读取的 Sidecar 补充信息）。
7. `GET /api/assets/:id/thumb`：校验 `isAuthorizedPath(asset.filePath)`，图片类型先 `fs.statSync(filePath)` 再调用 `agent-comfyui-workbench-core/assets` 导出的 `ensureThumb(filePath, stat)`；当 `sharp` 未安装返回 `undefined` 或非图片时无缝降级流式返回原图（带正确 `Content-Type` 与 `Cache-Control: private, max-age=86400`）。
8. `GET /api/assets/:id/workflow`：调用 `readFullSidecar(filePath)` 返回 `workflow` JSON 供导出下载（无则返回 404）。
9. `POST /api/assets/:id/favorite`：切换收藏状态并按一对多语义双向同步 `generation_runs.starred`。
10. `POST /api/assets/:id/trash` & `POST /api/assets/:id/restore`：单条移入回收站 / 还原。
11. `DELETE /api/assets/:id`：永久删除（仅允许删除 `trashed_at IS NOT NULL` 的记录）。
12. `POST /api/assets/:id/rerun`：0-token 确定性重跑：
    - **会话归属解析（遵守 `generation_runs.conversation_id NOT NULL`）**：优先使用 `body.conversationId`（UUID 校验且查库存在）→ 其次 `asset.conversationId`（查库仍存在）→ 若均无，服务端自动创建一个默认会话（`title: '资产重跑'`）并归属，返回 `{ run: GenerationRunDto, conversationId: string }`；
    - 支持 `asset.promptId === null` 的资产：直接以 `asset.filePath` 调 `comfyui_rerun`（失败时按 `asset.workflowId` + `asset.vars` 降级 `comfyui_run`），不传 `deliverNotice`，落库 `generation_runs`、广播 `run_registered` 并调用 `runSync.onRunRegistered`。

#### 前端独立业务域：`apps/web/src/features/assets/`
- **`RightPanelSlot` 保持纯布局壳（零跨 feature 依赖）**：通过 `gallerySlot?: ReactNode`、`expanded?: boolean`、`onToggleExpand?: () => void` 接收由 `App.tsx` 装配好的 `<AssetsPanel />`；宽屏展开时切换为覆盖右侧的大画廊抽屉。
- **`AssetMasonryGrid.tsx`（自适应不裁剪瀑布流）**：
  - `ResizeObserver` 动态列数：`<480px` → 2 列，`480–760px` → 3 列，`760–1060px` → 4 列，`>=1060px` → 5 列；
  - 最短列优先分配（Shortest-Column Masonry），图片 `w-full h-auto block` 配合 `aspectRatio: "${width} / ${height}"`，**零裁剪**（分页 append 保持列稳，新图 prepend 重分配属预期行为）。
- **`AssetCard.tsx`（对齐图一：底部 5 按钮 + `···` 更多菜单）**：
  - 图片区纯净无顶部悬浮按钮；点击图片打开灯箱；
  - 文字区：1 行截断正向提示词（无则显示文件名）+ 1 行元数据（`1024×1536 · seed ...`）；
  - 底部常驻 5 按钮 + `···` 省略号菜单：
    1. **复制图片**（`ClipboardItem` + `<canvas>` 转 PNG 写入剪贴板，成功显示绿色 ✓，失败提示 toast；非图片资产置灰提示）
    2. **换种重跑**（0-token 随机种子重跑）
    3. **收藏**（星标高亮，预留素材库 & M3 RAG）
    4. **加入对话**（挂载 `AssetRefChip` 到输入框）
    5. **移入回收站**
    6. **`···` 更多菜单**（复制提示词、导出工作流 JSON、下载原图、查看完整参数灯箱）
- **`AssetToolbar.tsx`**：搜索、仅收藏、方向（全部/横/竖/方）、工作流下拉、底模筛选、多选批量删除、刷新、回收站弹窗、宽屏展开切换（**无合并重复、无画草图**）。
- **`AssetTrashModal.tsx`**：查看回收站、还原、永久删除、清空回收站（二次确认）。
- **`ArtifactLightbox.tsx` 适配**：兼容 `AssetItemDto` 与 `RunStatusDto`（支持 `promptId === null`、支持视频 `<video controls>` / 音频 `<audio controls>` 播放、支持从灯箱直接触发收藏/重跑/加入对话）。

### 2.3 「加入对话」资产引用芯片 + 原生工具 `atelier_inspect_asset`

1. **前端引用交互**：
   - `Composer` 新增 `assetRefs: AssetItemDto[]` 与 `ComposerHandle.addAssetRef(asset)`（防重）；发送条件、按钮禁用状态与发送失败草稿回滚逻辑同步覆盖 `assetRefs`；输入框顶部展示紧凑引用芯片 `[缩略图] 引用 · workflow · 1024×1536 · ×`。
   - `ChatTimeline` 渲染用户消息中的 `AssetRefPart` 为紧凑引用卡片（点击开灯箱），并更新 notice-only 判定补充 `assetRefParts.length === 0`。
2. **服务端安全解析与历史清洗（闭合历史越权读盘）**：
   - `parseChatRequest` 校验 `assetIds` 为 UUID 数组（最多 8 个），允许 `text`、`images`、`assetIds` 三者至少其一非空。
   - `AgentLoopService.runTurn` 批量查 PG `assets` 表解析 `assetIds`（校验存在、`trashedAt IS NULL` 且 `workbench.isAuthorizedPath(asset.filePath)`），落库 `AssetRefPart[]`。
   - **`sanitizeHistoryMedia`（升级原 `sanitizeHistoryImages`）**：同时校验历史消息中的 `part.type === 'image'` 与 `part.type === 'asset_ref'`；凡 `!isAuthorized(part.path)`（含已永久删除导致 `ENOENT`）一律降级为 `[引用资产已移除或未授权，已省略]`，严禁把未授权/失效路径传给 `GeminiAdapter` 的 `fs.readFileSync`。
   - **LLM Adapter 序列化**：
     - DeepSeek & Gemini 将 `AssetRefPart` 序列化为一行极简索引（含 `assetId`、文件名、工作流、尺寸、seed、前 80 字摘要与 `atelier_inspect_asset` 调用提示），Gemini 对合法图片同步附带 `inlineData`。
3. **原生工具：`atelier_inspect_asset`**
   - 新增 `apps/server/src/agent/atelier-tools.ts`（`createAtelierNativeTools(assetsService)`），仅接收 `{ assetId: string }`，返回完整正/负提示词、全量 `vars`、底模、工作流 ID 与授权路径。
   - `tool-loader.ts` 的 `BASE_TOOL_NAMES` 显式登记 `'atelier_inspect_asset'`；`AgentLoopService` 的 `runTurn` 与 `runReactiveTurn` 共用合并后的全量工具列表（`workbench.getTools('full') + createAtelierNativeTools(this.assets)`），`REACTIVE_ALLOWED_TOOLS` 同步加入 `'atelier_inspect_asset'`。

---

## 三、任务拆解与实施顺序（Tasks 1 → 6）

严格遵守 `AGENTS.md` 单文件 ≤ 500 行（0 ESLint warning）与前端模块边界规范。

### Task 1：数据库 Schema、共享契约与 `chat-request` 校验扩展
- `apps/server/src/database/schema.ts` & `database.module.ts`：新增 `assets` 表与索引。
- `packages/shared/src/models.ts`、`messages.ts`、`events.ts`：新增 `AssetItemDto`、`AssetListResponse`、`AssetRefPart`、`ChatRequestInput.assetIds`、`asset_created` 事件。
- `apps/server/src/chat/chat-request.ts`：校验并透传 `assetIds`（UUID 数组，上限 8）。
- `apps/server/src/events/conversation-event-bus.service.ts`：新增全局 `broadcast(event)`。
- **验收**：`pnpm --filter @atelier/shared build`、`pnpm typecheck` 通过；新增 `assetIds` 校验单测。

### Task 2：服务端 `AssetsModule` 与 `RunSyncService` 入库钩子
- `apps/server/src/workbench/run-sync.service.ts`：
  - 暴露 `onRunDone(listener)`；
  - `applyMemToRow` 传入更新后最新行；`onRunRegistered` 在 DB 行已 `done` 且含 `artifacts` 时无条件触发 `onRunDone`；
  - `reconcileOnStartup` 挂至 `onApplicationBootstrap()`（保留公开方法）。
- 新增 `apps/server/src/assets/asset-meta-extractor.ts`（直接复用 `agent-comfyui-workbench-core/assets` 导出的 `metaSummary`、`mediaKindOf`、`MIME_BY_EXT`、`readMeta`、`readFullSidecar`）、`assets.service.ts`、`assets.controller.ts`（静态路由在 `:id` 前 + 统一 UUID 校验）、`assets.module.ts`（在 `AppModule` 导入）。
- 同步 `ConversationsController.toggleStar` 联动更新 `assets.favorite`。
- **验收**：服务端集成测试覆盖：初始即 `done` 与异步 `done` 均自动入库（含多图 batch）、纯 PG 筛选、收藏一对多双向联动、回收站软删/还原/物理删除（含磁盘已 `ENOENT` 不卡死）、`rerunFromAsset`（含 `promptId === null` 与无会话自动建会话）、非法 UUID 返回 400。

### Task 3：资产引用解析、历史清洗、LLM Adapter 与原生工具 `atelier_inspect_asset`
- 新增 `apps/server/src/agent/atelier-tools.ts`；更新 `tool-loader.ts`（`BASE_TOOL_NAMES` 加 `'atelier_inspect_asset'`）与 `agent-prompts.ts`（`sanitizeHistoryMedia` 覆盖 `asset_ref`、`REACTIVE_ALLOWED_TOOLS` 加 `'atelier_inspect_asset'`、系统提示词指引）。
- `apps/server/src/agent/agent-loop.service.ts`：`stampTurnId` 豁免 `asset_created`；`runTurn` 解析校验 `assetIds` 落库 `AssetRefPart[]`；`runTurn` 与 `runReactiveTurn` 共用合并后的工具列表。
- `apps/server/src/llm/deepseek.adapter.ts` & `gemini.adapter.ts`：序列化 `AssetRefPart`（Gemini 合法图片附带 `inlineData`）。
- **验收**：服务端测试覆盖：无效/回收站 `assetId` 返回错误且零 LLM 调用；已删除历史 `AssetRefPart` 经 `sanitizeHistoryMedia` 降级不读盘；模型调 `atelier_inspect_asset` 精确返回全量参数。

### Task 4：`comfyui_run` / `comfyui_run_batch` 卡片可展开参数
- 新增 `apps/web/src/features/runs/run-params.ts` & `RunParamsPanel.tsx`。
- 升级 `GenerationRunCard.tsx`（头部「参数 ▾」折叠按钮 + 展开面板 + 产物「加入对话」回调 `onAddToChat`）与 `ArtifactLightbox.tsx`（兼容 `AssetItemDto` 与视频/音频）。
- **验收**：Vitest 单测覆盖参数提取、展开/折叠交互、空参数隐藏按钮与「加入对话」回调。

### Task 5：前置瘦身 `App.tsx` + 前端 `features/assets/` 瀑布流资产库 + 引用芯片接入
- **前置瘦身**：从 `App.tsx`（当前 483 行）抽离会话加载/发送/重跑编排 hook（`features/chat/useChatSession.ts`），使 `App.tsx` 降至 ≤ 350 行后再装配资产库。
- `apps/web/src/api/client.ts`：新增资产库全部 API 方法与 `assetThumbUrl` / `assetWorkflowUrl`。
- 新增 `apps/web/src/features/assets/`（`AssetMasonryGrid.tsx`、`AssetCard.tsx`、`AssetToolbar.tsx`、`AssetTrashModal.tsx`、`AssetsPanel.tsx`、`index.ts`）。
- 升级 `RightPanelSlot.tsx`（纯槽位注入 `gallerySlot` + 宽屏展开模式）、`Composer.tsx`（`AssetRefChip` + `addAssetRef` + 发送条件与失败草稿回滚）、`ChatTimeline.tsx`（`AssetRefPart` 渲染 + notice-only 判定更新）、`useConversationEvents.ts`（显式拦截 `asset_created`）。
- **验收**：Vitest 单测覆盖：`AssetCard` 底部 5 按钮与 `···` 菜单、`AssetMasonryGrid` 不裁剪渲染、`Composer` 挂载/移除资产引用芯片并发送 `assetIds`。

### Task 6：文档同步与全量门禁验收
- 更新 [AGENTS.md](../AGENTS.md)（补充 `AssetsModule` 与前端 `features/assets/` 业务域）。
- 运行 `pnpm check`（`lint` + `typecheck` + `test` + `build`），确认 **0 error、0 warning**。
- 实机端到端验收：可展开参数卡片、PG 瀑布流资产库（侧栏/宽屏切换 + 底部 5 按钮 + `···` 菜单 + 回收站）、点击「加入对话」以引用芯片发送并由 Agent 自动调用 `atelier_inspect_asset` 微调出图。
