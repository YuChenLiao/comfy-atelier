# 执行计划：移植素材库（PG 个人素材 + 双向兼容 dsh 导入导出 + 统一素材引用芯片）

> 创建日期：2026-12-20（已通过独立架构评审子代理源码级审核并完成全部 P0/P1 修订定稿）
> 前置基线：资产库与引用闭环已落地（`master @ 87fd14f`），依赖 `agent-comfyui-workbench-core@^0.11.3`。
> 核心目标：
> 1. **PG 持久化个人素材库 + 复用 `@cwb/core` 公共只读包**：个人素材条目与组合卡存 PostgreSQL（物理槽位图片存 Atelier 受控目录），通过内存热镜像实现 `MaterialPackProvider` 覆盖注册到 `runtime.materialRegistry`，**并切断旧文件版 `driver.materials.personal()` + 覆写 `comfyui_material` 写动作委派 PG**，杜绝读写脑裂；
> 2. **100% 双向兼容 `dsh` 素材包导入导出（`cwb-material-pack/v1`）**：兼容导入 dsh 导出的 ZIP / 裸 JSON；Atelier 导出的 ZIP 逐字段对齐规范，可直接无损导回 dsh 插件端；
> 3. **合并「加入对话」与「发提示词」为统一引用芯片**：交互与资产库保持一致，输入框/消息仅挂紧凑素材引用芯片，Agent 通过原生只读工具 `atelier_inspect_material` 按需拉取完整提示词、组合卡成员或落盘图片路径（图鉴拼图板不做裁切，直接引导模型用文本提示词）；
> 4. **资产库 → 个人素材库联动**：在资产库卡片 `···` 更多菜单增加「存为个人素材」，一键带入资产图片与参数打开新建表单。

---

## 一、数据模型与模块边界设计

### 1.1 PostgreSQL 表结构（`apps/server/src/database/schema.ts` & `database.module.ts`）

个人素材数据 100% 落 PostgreSQL，物理槽位图片存放在 Atelier 受控目录（默认 `<repo>/data/materials/personal`，可通过环境变量 `ATELIER_MATERIALS_DIR` 覆盖，与 dsh 插件的 `~/.dsh-comfyui-workbench/personal-materials` 彻底物理隔离）：

```sql
CREATE TABLE IF NOT EXISTS material_entries (
  id text PRIMARY KEY,                                -- 安全白名单 /^[a-zA-Z0-9_-]{1,64}$/
  role text NOT NULL DEFAULT 'character',             -- character|pose|costume|style|detail|scene|prompt|other
  name text NOT NULL,
  en text,
  subtitle text,
  description text,
  taxonomy jsonb NOT NULL DEFAULT '["默认分类"]'::jsonb,
  tags jsonb NOT NULL DEFAULT '[]'::jsonb,
  prompt text,
  negative_prompt text,
  adult boolean NOT NULL DEFAULT false,
  media jsonb NOT NULL DEFAULT '[]'::jsonb,           -- MaterialMedia[]（slot 严格 /^[a-zA-Z0-9_-]{1,40}$/，路径 images/<id>/<slot>.<ext>）
  extra jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_material_entries_role_created
  ON material_entries (role, created_at DESC);

CREATE TABLE IF NOT EXISTS material_collections (
  id text PRIMARY KEY,                                -- 安全白名单 /^[a-zA-Z0-9_-]{1,64}$/
  name text NOT NULL,
  description text,
  palette text,
  refs jsonb NOT NULL DEFAULT '[]'::jsonb,            -- string[]（上限 64）
  prompt text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_material_collections_created
  ON material_collections (created_at DESC);
```

- **白名单与文件安全边界**：
  - `id` 严格匹配 `/^[a-zA-Z0-9_-]{1,64}$/`；`slot` 严格匹配 `/^[a-zA-Z0-9_-]{1,40}$/`（与 dsh `personal-store.ts` 完全一致，防止导出 ZIP 被 dsh 拒绝）；
  - 所有槽位图片路径经 `resolveInside(personalDir, relativePath)` 防路径穿越，**绝不把 `personalDir` 混入 `WorkbenchService.mediaRoots`**（死守 `/api/media/file` 仅放行 `outputDir` / `uploadsDir` 的 P0 红线）；
  - 图片字节必须满足 `32 <= buffer.length <= 16MB` 且经 `mediaTypeOf(buffer)` 校验为 PNG/JPEG/WebP；替换同 `slot` 图片若扩展名变化（如 `.png` → `.jpg`），必须同步删除旧扩展名文件；
  - 双写失败回滚：新建/编辑先写图片再写 PG，PG 抛错时清理本次新写入的图片文件；删除时先删 PG 行再清理 `images/<id>` 目录。

### 1.2 PG 热镜像 `MaterialPackProvider` + 切断旧文件 store 脑裂（闭合 P0-1）

经核查 `@cwb/core@0.11.3` 源码，`createStandaloneRuntime()` 会把文件版 `personalStore` 同时放进 `materialRegistry` 与 `driver.materials.personal()` 闭包中，而 `comfyui_material` 工具的写动作直接同步调用 `driver.materials.personal()`：

1. **读路径覆盖**：`MaterialsService.onModuleInit()` 启动时从 PG 一次性加载全部 `material_entries` / `material_collections` 到内存热镜像，构造 `pgPersonalProvider`（实现 `MaterialPackProvider`，复用 `buildPackManifest`、`scoreMaterialMatch`），调用 `this.workbench.runtime.materialRegistry.register(pgPersonalProvider)` 覆盖 `'personal'`，并在 `OnModuleDestroy` 调用返回的 disposer 清理；
2. **彻底切断旧文件 store**：`MaterialsService.onModuleInit()` 同步覆盖 `runtime.driver.materials.personal = () => undefined`，杜绝任何路径静默写入 `~/.dsh-comfyui-workbench/personal-materials/pack.json`；
3. **工具写路径统一委派 PG**：在 `AgentLoopService.getAllTools()` 中包装替换 `comfyui_material` 工具——只读动作（`packs` / `search` / `get` / `collections` / `fetch`）透传给原工具（已走 PG 热镜像），写动作（`create` / `update` / `upsert_collection` / `import_bundle`）异步委派给 `MaterialsService` 写 PG 并刷新热镜像！

### 1.3 单向 NestJS 模块依赖图（严禁循环依赖与 `forwardRef`）

```mermaid
flowchart TB
  DbMod["DatabaseModule (@Global)"]
  EvMod["EventsModule (@Global)"]
  WbMod["WorkbenchModule (@Global)"]
  AstMod["AssetsModule (@Global)"]
  MatMod["MaterialsModule (@Global)\nMaterialsService · MaterialsController"]
  AgMod["AgentModule\nAgentLoopService · TurnInputResolver · AtelierTools"]
  ChatMod["ChatModule\nChatController · ConversationsController"]

  AstMod --> DbMod & WbMod & EvMod
  MatMod --> DbMod & WbMod & AstMod
  AgMod --> DbMod & WbMod & AstMod & MatMod & EvMod
  ChatMod --> DbMod & WbMod & AstMod & AgMod & EvMod
```

### 1.4 共享契约扩展（`packages/shared`）

1. **`packages/shared/src/models.ts`**：
   - 新增：`MaterialRole`、`MaterialCropDto`、`MaterialMediaDto`、`MaterialHitDto`、`MaterialCollectionHitDto`（`ref` 严格维持 `<packId>:<id>` 与 `@cwb/core` 一致）、`MaterialPackManifestDto`、`MaterialSearchResponse`、`MaterialImportResult`、`MaterialInspectResult`。
2. **`packages/shared/src/messages.ts`**：
   - 新增 `MaterialRefPart` 并入 `MessagePart`（**不持久化本机绝对路径**，避免泄露服务器路径与失链）：
     ```ts
     export interface MaterialRefPart {
       type: 'material_ref'
       /** 与 @cwb/core 一致的 '<packId>:<id>' */
       ref: string
       kind: 'entry' | 'collection'
       packId: string
       packName: string
       name: string
       role?: MaterialRole
       slot?: string
       slotLabel?: string
       hasImage: boolean
       /** 远端拼图板用于前端按 pack+file 复用缓存与纯 CSS cropViewportStyle 预览单格 */
       imageFile?: string
       crop?: MaterialCropDto
       promptSummary?: string
     }
     ```
   - `ChatRequestInput` 新增可选 `materialRefs?: Array<{ ref: string; kind?: 'entry' | 'collection'; slot?: string }>`（上限 8 个，默认 `kind: 'entry'`）。

---

## 二、核心功能详细设计

### 2.1 100% 双向兼容 `dsh` 导入导出（`apps/server/src/materials/material-bundle.ts`）

直接复用 `agent-comfyui-workbench-core/materials` 的 `buildZip`、`readZip`、`mediaTypeOf`、`extOfMediaType`、`isMaterialRole`：

1. **导出 ZIP（`GET /api/materials/personal/export`）**：
   - `rowToMaterialEntry()` 严格剥离所有 PG `null` 可选字段及 `adult === false`，仅在真值/非空时序列化 `en`/`subtitle`/`description`/`prompt`/`negativePrompt`/`adult: true`；
   - 拼装标准 `MaterialPackFile`（`schema: 'cwb-material-pack/v1'`、`id: 'personal'`、`name: '我的素材'`、`version: '1'`、`kind: 'local'`、`writable: true`、`defaultRole: 'character'`、`entries`、`collections`），连同全部 `images/<id>/<slot>.<ext>` 用 `buildZip` 打包输出 `application/zip`。
2. **导入 ZIP / 裸 JSON（`POST /api/materials/personal/import`）**：
   - **仅走 `multipart/form-data`**（`FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: 64 * 1024 * 1024 } })`），支持 query `mode=merge|rename`（默认 `merge`）；
   - 自动检测 ZIP 前两字节 `0x50 0x4B`（优先匹配根目录 `pack.json`，再回退 `*/pack.json`）或裸 JSON；
   - **容错与清洗规则 100% 对齐 dsh `personal-store.ts`**：
     - 仅强制 `schema === 'cwb-material-pack/v1' && Array.isArray(entries)`（不因第三方手写包的 `pack.id` 大小写拒绝导入）；
     - 跳过 `name` 为空的条目；未知 `role` 降级 `'other'`；`taxonomy` 上限 2（导入空时默认 `['导入素材']`，新建空时默认 `['默认分类']`）；`tags` 上限 40；`collections.refs` 上限 64；
     - `rename` 模式下冲突条目生成新安全 `id`，同时 `renamed += 1` 且 `added += 1`；
     - 无论 `merge` 或 `rename`，若 `incoming.id !== 'personal'` 或条目被重命名，均同步改写 `collections.refs` 中 `${incoming.id}:<oldId>` 与 `personal:<oldId>` 为 `personal:<finalId>`。

### 2.2 统一后端 HTTP 面（`MaterialsController`，前缀 `/api/materials`）

- **只读聚合面**：
  - `GET /api/materials/packs`
  - `GET /api/materials/search`（`pack`、`q`、`role`、`category`、`subcategory`、`safe`、`limit`、`offset`）
  - `GET /api/materials/entry?ref=<pack:id>`
  - `GET /api/materials/collection?ref=<pack:id>`（供消息中点击组合卡引用芯片打开详情）
  - `GET /api/materials/collections`（`pack`、`q`、`limit`、`offset`）
  - `GET /api/materials/image`（支持 `ref`+`slot`+`size` 与远端图板 `pack`+`file`）：**`image.from === 'local'` 返回 `Cache-Control: no-cache`**（防止个人素材换图后 24 小时旧缓存），仅远端只读包使用 `private, max-age=86400`。
- **个人素材写面（彻底避免 Express 默认 100kb JSON 413）**：
  - `POST /api/materials/personal/entries` & `PUT /api/materials/personal/entries/:id`：**统一采用 `multipart/form-data`**（`FilesInterceptor('files', 8, { storage: memoryStorage(), limits: { fileSize: 16 * 1024 * 1024 } })` + `metadata` JSON 表单字段携带元数据、`slots` 标签数组、`fromAssetId`、`fromMaterialRef`、`removeSlots`），无需抬高全局 JSON limit、零 base64 膨胀且 E2E 与生产一致；
    - `fromAssetId`：校验资产存在、`trashedAt IS NULL`、`workbench.isAuthorizedPath(filePath)`；图片资产复制一份进 `personalDir/images/<id>/<slot>.<ext>`，视频/音频资产仅继承提示词与标签（不强拷非图片文件）；
    - `fromMaterialRef`：若目标槽位带 `crop`（图鉴拼图板），**不拷贝未裁切整板**，存为纯提示词卡（保留完整 `name`/`en`/`prompt`/`tags`/`taxonomy`/`extra.sourceRef`）并返回提示；普通单图/多槽位素材则拉取原图拷贝入库。
  - `DELETE /api/materials/personal/entries/:id`
  - `POST /api/materials/personal/collections` & `DELETE /api/materials/personal/collections/:id`
  - `GET /api/materials/personal/export` & `POST /api/materials/personal/import`

### 2.3 统一引用芯片、内存态视觉注入与 `atelier_inspect_material`

1. **安全引用解析与内存态 Gemini 视觉注入（闭合 P0-3）**：
   - `parseChatRequest` 校验 `materialRefs` 为对象数组（上限 8，每项校验 `ref` 符合 `<packId>:<id>` 白名单正则、`kind` 为 `'entry' | 'collection'`、可选 `slot` 符合安全字符集）；`text` / `images` / `assetIds` / `materialRefs` 四者至少其一非空。
   - **前置拆分**：将 `agent-loop.service.ts`（当前 491 行）中的用户输入解析逻辑抽到同目录 `apps/server/src/agent/turn-input-resolver.ts`，保持 `agent-loop.service.ts` ≤ 430 行！
   - 历史清洗与视觉注入（在 `AgentLoopService.executeModelLoop` 中执行）：
     - 校验历史消息中的 `MaterialRefPart`：若 `packId === 'personal'` 且条目已从 PG 删除，降级为纯文本 `[引用素材已移除，已省略]`；
     - 仅在本次回合内存态，通过 `MaterialsService.resolveAuthorizedPersonalImage(ref, slot)`（内部严格 `resolveInside(personalDir, rel)` + `fs.realpathSync.native` + ≤ 4MB + `mediaTypeOf` 校验）构建非持久化 `Map<string, { mimeType: string; data: string }>` 经 `LlmTurnInput.resolvedMaterialImages` 传入 `GeminiAdapter` 生成 `inlineData`（绝不触碰 `WorkbenchService.mediaRoots`）。
2. **原生工具：`atelier_inspect_material`**
   - 在 `apps/server/src/agent/atelier-tools.ts` 中新增 `atelier_inspect_material`（与 `atelier_inspect_asset` 并列登记进 `BASE_TOOL_NAMES` 与 `REACTIVE_ALLOWED_TOOLS`）：
     - 入参：`{ ref: string, kind?: 'entry' | 'collection', slot?: string, materialize?: boolean }`（同时兼容误传 `collection:<pack>:<id>` 并经专用 `parseMaterialTarget` 解析）；
     - 始终附带 `untrustedNotice: UNTRUSTED_MATERIAL_NOTICE` 防止外部素材提示词注入；
     - **拼图板保护（P1-1）**：当目标槽位带 `crop !== undefined` 时，`materialize: true` **拒绝落盘整板**，返回 `{ materialized: false, isSpriteSheet: true, note: '该素材为多格拼图板，请直接使用 prompt/en 文本提示词，勿将整板喂入图槽。' }`；
     - **Reactive 严格只读不变量（P1-5）**：工厂函数传入 `allowMaterialize: boolean`，Reactive 回合固定为 `false`（拒绝一切写盘请求）；
     - **安全落盘与容量控制**：用户回合 `materialize: true` 落盘到 `path.join(workbench.uploadsDir, 'materials')`，文件名经严格 ASCII/短 hash 消毒 + 随机临时文件原子写（`${target}.${rand}.tmp` + `renameSync`）+ 目录上限清理（超 200 文件或 500MB 按 mtime LRU 淘汰旧文件）。

### 2.4 前端 `features/materials/`、宽屏保活与资产库联动

- **组件边界与 500 行门禁**：
  - `Composer.tsx`（当前 338 行）前置拆出同域 `apps/web/src/features/chat/ComposerRefChips.tsx`（统一渲染 `assetRefs`、`materialRefs` 与 `attachments`），保持 `Composer.tsx` 远低于 500 行；
  - `apps/web/src/features/materials/` 独立业务域（所有跨 feature 导入一律通过 `features/materials/index.ts`，对外暴露 `MaterialsPanel`、`PersonalMaterialModal`、`MaterialDetailModal`、`cropViewportStyle`）：
    - `crop-style.ts`：纯 CSS `cropViewportStyle`（零 Canvas 裁切）；
    - `MaterialCard.tsx`：统一卡片，底部操作精简为 **加入对话**（合并原加对话 + 发提示词）、**收进我的素材**（公共包）或 **编辑 / 删除**（个人库）+ **`···`**（复制提示词、查看详情）；
    - `MaterialFilterBar.tsx`：搜索防抖、角色筛选、一/二级分类级联、「只看常规」开关，个人库提供新建素材、新建组合卡、导入 ZIP/JSON、导出 ZIP；
    - `MaterialDetailModal.tsx`：同时支持普通素材（多槽位切换、图鉴单格/整板 CSS 切换）与**组合卡详情**（展开成员列表与预拼提示词），底部统一「加入对话」；
    - `CollectionGrid.tsx`、`CollectionEditorModal.tsx`、`PersonalMaterialModal.tsx`、`MaterialsPanel.tsx`。
- **右侧槽位受控与保活（P1-6 & P1-7）**：
  - `RightPanelSlot.tsx` 将 `activeTab` 受控化（由 `App.tsx` 传入 `activeTab` / `onTabChange`），切到 `workflows` 时自动收起宽屏；`gallerySlot` 与 `materialsSlot` 首次访问后采用 CSS `hidden` 保活（保留筛选词与滚动位置）；
  - `AssetCard.tsx` → `AssetMasonryGrid.tsx` → `AssetsPanel.tsx` 透传 `onSaveAsMaterial(asset)`，在 `···` 菜单新增「存为个人素材」（视频/音频资产提示仅保存提示词与标签）；保存成功后递增 `materialsRefreshVersion` 触发 `MaterialsPanel` 即时刷新。

---

## 三、任务拆解与实施顺序（Tasks 1 → 6）

### Task 1：数据库 Schema、共享契约与 `chat-request` 校验扩展
- `apps/server/src/database/schema.ts` & `database.module.ts`：新增 `material_entries` 与 `material_collections` 表及索引。
- `packages/shared/src/models.ts` & `messages.ts`：新增素材 DTO、`MaterialRefPart`、`ChatRequestInput.materialRefs`。
- `apps/server/src/chat/chat-request.ts`：校验并透传 `materialRefs`（白名单正则、上限 8、四类输入至少其一非空）。
- **验收**：`pnpm --filter @atelier/shared build` 与 `pnpm typecheck` 通过；新增 `parseChatRequest` `materialRefs` 单测。

### Task 2：服务端 `MaterialsModule`（PG 热镜像、切断旧 store、双向 dsh 导入导出与 multipart 上传）
- 新增 `apps/server/src/materials/material-bundle.ts`、`materials.service.ts`、`materials.controller.ts`、`materials.module.ts`（注册进 `AppModule`）。
- 实现 PG 热镜像覆盖 `materialRegistry`、`driver.materials.personal = () => undefined` 切断旧文件 store、`OnModuleDestroy` 释放注册、multipart 槽位图增删改（含改扩展名清理与双写回滚）、`fromAssetId`（非图片仅存提示词）、`fromMaterialRef`（拼图板存纯提示词卡）、`image.from === 'local'` 返回 `no-cache`、以及 `GET /api/materials/collection`。
- **验收**：服务端集成测试覆盖：PG CRUD 与热镜像同步、**dsh 兼容 ZIP 导出 → 导入往返（含 `merge` / `rename`、`collections.refs` 改写、`null` 字段剥离、`slot` 40 字符白名单校验）**、路径穿越与非法魔数拦截、旧文件 store 已被切断不写 `~/.dsh-comfyui-workbench/personal-materials`。

### Task 3：前置拆分 `turn-input-resolver.ts`、内存态视觉注入、原生工具 `atelier_inspect_material` 与 `comfyui_material` 写委派
- 新增 `apps/server/src/agent/turn-input-resolver.ts`（压低 `agent-loop.service.ts` 至 ≤ 430 行）。
- 更新 `apps/server/src/agent/atelier-tools.ts`（新增 `atelier_inspect_material`，支持拼图板防整板落盘、安全随机临时文件原子写、uploads/materials LRU 清理、Reactive 禁用 `materialize`；同时提供 `wrapCoreMaterialTool` 将 `comfyui_material` 写动作异步委派到 `MaterialsService`）。
- 更新 `tool-loader.ts`、`agent-prompts.ts`、`agent-loop.service.ts`、`llm.types.ts`、`deepseek.adapter.ts`、`gemini.adapter.ts`（通过 `LlmTurnInput.resolvedMaterialImages` 安全注入个人库图片，不扩大 `mediaRoots`）。
- **验收**：服务端测试覆盖：无效 `ref` 返回错误且零 LLM 调用；有效条目与组合卡落库 `MaterialRefPart`；已删个人素材历史引用自动降级；`atelier_inspect_material` 拒绝落盘带 `crop` 拼图板、Reactive 回合拒绝 `materialize`、`comfyui_material` 写动作落 PG 而非文件库。

### Task 4：前端 `api/client.ts` 与 `features/materials/` 完整面板
- `apps/web/src/api/client.ts`：新增素材库全部 HTTP 方法（含 `FormData` 新建/编辑/导入）与图片/导出 URL helper。
- 新增 `apps/web/src/features/materials/`：`crop-style.ts`、`MaterialCard.tsx`、`MaterialFilterBar.tsx`、`MaterialDetailModal.tsx`（含组合卡详情）、`CollectionGrid.tsx`、`CollectionEditorModal.tsx`、`PersonalMaterialModal.tsx`、`MaterialsPanel.tsx`、`index.ts`。
- **验收**：Vitest 单测覆盖：`MaterialCard` 统一「加入对话」+ `···` 菜单、图鉴 CSS 预览、个人库编辑/删除入口。

### Task 5：前置拆分 `ComposerRefChips.tsx` + 接入 `RightPanelSlot` 保活、`ChatTimeline` 引用与资产库「存为个人素材」
- 拆出 `apps/web/src/features/chat/ComposerRefChips.tsx`，升级 `Composer.tsx`（`materialRefs` + `addMaterialRef` + 发送与回滚）、`ChatTimeline.tsx`（`MaterialRefPart` 渲染含图鉴 `crop` 单格缩略图 + 点击打开详情）与 `useChatSession.ts`。
- 升级 `RightPanelSlot.tsx`（受控 `activeTab`、切 `workflows` 自动收起宽屏、CSS `hidden` 保活）与 `AssetCard.tsx` / `AssetMasonryGrid.tsx` / `AssetsPanel.tsx`（透传 `onSaveAsMaterial`）。
- `App.tsx` 轻量装配 `MaterialsPanel`、资产转素材弹窗、消息引用详情弹窗与 `materialsRefreshVersion` 联动（保持 `App.tsx` ≤ 350 行）。
- **验收**：Vitest 单测覆盖：`Composer` 同时挂载资产 + 素材引用芯片发送 `assetIds` + `materialRefs`；`AssetCard` `···` 菜单出现「存为个人素材」并触发回调。

### Task 6：文档同步与全量门禁验收
- 更新 [AGENTS.md](../AGENTS.md)（补充 `MaterialsModule` 与前端 `features/materials/` 业务域）。
- 运行 `pnpm check`（`lint` + `typecheck` + `test` + `build`），确认 **0 error、0 warning**。
- 实机端到端验收：右侧「素材库」Tab（宽屏切换 + 保活）、dsh ZIP 导入与反向导出验证、资产库「存为个人素材」联动、以及点击「加入对话」挂载素材引用芯片并由 Agent 自动调用 `atelier_inspect_material` 生图。
