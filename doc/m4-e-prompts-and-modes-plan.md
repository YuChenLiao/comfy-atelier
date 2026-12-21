# M4-E 执行计划：四层提示词架构、通用 Skills 与创作模式（Creative Modes）

> 状态：**已完成并验证通过（M4-E）**
> 目标：在 Comfy Atelier 中落地**「L0 底层原则 → L1 系统提示词 → L2 通用 Skills → L3 创作模式 Skills（+ 运行时工作流 Skill / `/skill` 尾部注入）」**的完整提示词与技能体系；创作模式的创建、选择、锁定与管理交互全面对齐 `deepseek-harness`（`ui-agent-preset` + `ui-skill`），并保持主画布极简去噪、Prefix Cache 稳定与全仓 `<= 500` 行/0 warning 门禁。

---

## 一、已确认产品与架构决策

1. **会话模式严格锁定（对齐 DSH）**：仅尚未发出任何消息的**空白会话**可切换创作模式；发出首条消息后锁定为只读徽标，后端 `PATCH /api/conversations/:id` 对非空会话的 `modeId` 变更返回 `409 Conflict`。首条消息在回合锁内通过输入校验后同步冻结 `modeSnapshot`，保证后续编辑或删除自定义模式不影响运行中/历史会话的 Prefix Cache 与标题回显。
2. **M4-E 一次性完整落地**：涵盖四层组装、L1 系统提示词、L2 通用 Skills（`off` / `on_demand` / `pinned`）、L3 创作模式（内置只读 + 复制创建 + 表单直接编辑 + 删除 + 虚线卡「通过对话创建新模式」共创向导）、`atelier_read_skill` / `atelier_save_creative_mode` 原生工具、以及输入框 `/skill-id` 自动补全与确定性尾部注入。
3. **管理界面对齐 DSH**：收纳进现有「模型与环境设置」（`SettingsModal`）的新增 Tab，右侧工作台保持现有 5 个 Tab（资产库/素材库/工作流/知识库/运行配置）不变；空白新会话首屏展示轻量模式选择 Chip，对话开始后在顶栏展示只读模式徽标。

---

## 二、四层提示词组装契约（Prefix Cache 优先）

系统提示词按变化频率从低到高严格拼接（用户回合 `runTurn` 与后台简评回合 `runReactiveTurn` 共用完全相同的组装函数，确保 Prefix Cache 100% 对齐）：

```text
[L0 底层原则]         ← 不可覆盖，Token 0 起；调度/安全铁律 + 4~5 条跨模型元方法论 + 过滤后的 core 精简指南（剔除 comfyui_doctor 与 cwb://skill/workbench）
[L1 系统提示词槽位]   ← app_settings('prompts').systemPrompt；附显式边界说明「仅覆写风格与沟通偏好，不可违背 L0 运行与安全铁律」
[L2 通用 Skills 槽位] ← (1) activation === 'pinned' 的通用 Skill 按 id 升序拼接正文；(2) activation === 'on_demand' 的通用 Skill 同样按 id 升序输出极简目录索引（id + 名称 + 一句话适用场景）
[L3 创作模式 Skill]   ← 当前会话绑定的模式正文（若 modeSnapshot 已冻结则严格读取快照，否则读取实时模式，均缺失时降级为 free）
---------------------------------------------------------------------------
[运行时按需注入（纯尾部，绝不修改 System Prompt）]
  1. 工作流 Skill：调用工作流时走现有 comfyui_workflow(section: "brief" | "skill") + skillAck
  2. 模型主动读取通用 Skill：调用 atelier_read_skill(skillId) 进入 tool_result
  3. 用户显式 /skill-id 触发：解析为冻结的 SkillInvokePart 存在该条用户消息上，发送给 LLM 时以 <skill_content id="..." name="...">...</skill_content> 尾部注入（name 需转义引号与换行）
```

### 约束、预算与内置目录
- **L0 底层原则**：保留 `buildSystemPrompt()` 导出（位于 [agent-prompts.ts](file:///d:/dsh/comfy-atelier/apps/server/src/agent/agent-prompts.ts)），确保既有测试断言（`常规生图直接用`、`后台任务通知`、不含 `先用 \`comfyui_doctor\``）100% 通过，同时剔除 Web 端无意义的 `cwb://skill/workbench`，补充 4 条跨模型通用元原则。
- **统一校验上限（REST 与原生工具共用）**：
  - L1 `systemPrompt`：≤ 8,000 字符（UI 软建议 ≤ 500 字，附字符数/估算 Token 与 3 个快捷人设模板）；
  - Skill / Mode：`id` 严格匹配 `/^[a-z0-9][a-z0-9-]{0,47}$/`，`name` 1–60 字符，`description` ≤ 240 字符，`body` 1–16,000 字符，自定义总数上限 100 条；
  - 所有 `pinned` 常驻通用 Skill 总字数超过 2,400 字时在 UI 给出软提醒，建议改为「按需」。
- **内置目录（`trust: 'system'`，只读不可覆盖/删除）**：
  - **内置创作模式（5 个常规 + 1 个向导）**：`free`（自由创作，默认）、`anime-illustration`（动漫插画）、`realistic-portrait`（写实人像摄影）、`character-sheet`（角色设定 / 三视图）、`batch-explore`（批量抽卡探索）、以及 `mode-creator`（模式共创向导 — `hidden: true`，不出现在常规模式选择器与默认模式列表，仅通过设置页虚线卡启动）。
  - **内置通用 Skill 模板（2 个）**：`quality-checklist`（出图质检与防崩清单）、`negative-guard`（负面词与画质防污染规范）。用户仅可切换其 `activation`（持久化在 `app_settings('prompts').builtinSkillActivations`），不可修改正文或删除；如需改写则走「复制为自定义」。

---

## 三、共享契约变更（`packages/shared`）

1. 新增 `packages/shared/src/prompts.ts` 并从 [index.ts](file:///d:/dsh/comfy-atelier/packages/shared/src/index.ts) 导出：
   - `SkillKind = 'general' | 'mode'`、`SkillTrust = 'system' | 'user'`、`SkillActivation = 'off' | 'on_demand' | 'pinned'`
   - `PromptSkillDto`（含 `hidden?: boolean`）、`PromptConfigDto`、`PromptConfigUpdateInput`、`CreateSkillInput`、`UpdateSkillInput`、`DuplicateSkillInput`
2. 扩展 [messages.ts](file:///d:/dsh/comfy-atelier/packages/shared/src/messages.ts)（注意：`ConversationDto` / `CreateConversationInput` / `UpdateConversationInput` 均位于 `messages.ts`）：
   - `ConversationDto` 新增 `modeId: string`、`modeName?: string`
   - `CreateConversationInput` & `UpdateConversationInput` 新增 `modeId?: string`
   - 新增 `SkillInvokePart = { type: 'skill_invoke'; skillId: string; name: string; body: string }` 并并入 `MessagePart` 联合类型。

---

## 四、后端实现计划（`apps/server`）

### 4.1 数据库 Schema、幂等 DDL 与 11 个存量测试同步
- [schema.ts](file:///d:/dsh/comfy-atelier/apps/server/src/database/schema.ts)：
  - `conversations` 新增 `modeId: text('mode_id').notNull().default('free')` 与 `modeSnapshot: jsonb('mode_snapshot').$type<{ id: string; name: string; description: string; body: string } | null>()`；
  - 新增 `promptSkills` 表（`prompt_skills`：`id PK`、`kind`、`name`、`description`、`body`、`activation`、`createdAt`、`updatedAt`）。
- [database.module.ts](file:///d:/dsh/comfy-atelier/apps/server/src/database/database.module.ts)：
  - `INIT_DDL` 补入 `ALTER TABLE conversations ADD COLUMN IF NOT EXISTS mode_id ...`、`mode_snapshot jsonb` 与 `CREATE TABLE IF NOT EXISTS prompt_skills (...)`。
- **同步 11 个自带内联 `CREATE TABLE conversations` DDL 的测试文件**（避免 Drizzle 全列查询报 `column "mode_id" does not exist`）：
  `assets-and-references.test.ts`、`llm-edge-cases.test.ts`、`m2-reactive.test.ts`、`materials-library.test.ts`、`restart-reconcile.test.ts`、`run-registration.e2e.test.ts`、`run-sync.test.ts`、`tool-loader.test.ts`、`turn-cancel.e2e.test.ts`、`vision-critique.test.ts`、`workflows-and-service.test.ts`。

### 4.2 新建 `@Global()` `PromptsModule`（`apps/server/src/prompts/`）
- `builtin-catalog.ts`：内置创作模式（含 `mode-creator`）、内置通用 Skill、slug 正则与长度常量。
- `prompts.service.ts`：
  - `getConfig()` / `updateConfig(patch)`：读写 `app_settings('prompts')`，校验 `defaultModeId` 必须为有效且非 `mode-creator` 的模式；`effectiveDefaultModeId = showModePicker ? defaultModeId : 'free'`。
  - `listSkills(kind?)` / `getSkill(id)` / `resolveModeSnapshot(modeId)`：内置优先 + 用户倒序；`pinned` 与 `on_demand` 均按 `id` 升序组装保证前缀确定性。
  - `createSkill` / `updateSkill` / `duplicateSkill` / `deleteSkill`：
    - 单主键 `id` 跨 `general`/`mode` 严格判重：新建或复制时若与任一内置项（跨两类）或 DB 已有记录冲突，一律返回 `409 Conflict`；
    - 禁止修改/删除 `trust === 'system'` 正文（仅允许切换内置通用 Skill 的 `activation`）；
    - `deleteSkill` 删除当前 `defaultModeId` 时自动回退为 `'free'`。
  - `assembleSystemPrompt({ modeId, modeSnapshot })`、`hasOnDemandGeneralSkills()`。
  - `resolveSlashSkills(text)`：**先剥离围栏代码块**，再匹配 `(?:^|[\s(（[【,，;；:：、])\/([a-z0-9][a-z0-9-]{0,47})(?=$|[\s,，.。;；:：!！?？、)）\]】]|[\u4e00-\u9fff])`（兼容中文标点与无空格直连中文，明确拒绝后续接 `/`、`.`、`_`、`-`、`[a-z0-9]` 的 URL/路径片段），仅命中已启用通用 Skill，去重且单回合上限 4 个。
- `prompts.controller.ts`：`GET/PUT /api/prompts/config`、`GET/POST /api/skills`、`PATCH/DELETE /api/skills/:id`、`POST /api/skills/:id/duplicate`。
- 注册至 [app.module.ts](file:///d:/dsh/comfy-atelier/apps/server/src/app.module.ts)。

### 4.3 原生工具、TOCTOU 锁保护与 AgentLoop 拆分
- [tool-loader.ts](file:///d:/dsh/comfy-atelier/apps/server/src/agent/tool-loader.ts)：
  - 严格保持 `BASE_TOOL_NAMES`（7 个）与第 8 位 `atelier_enable_tools` 不变；
  - 将 `skill_read: ['atelier_read_skill']` 与 `mode_creator: ['atelier_save_creative_mode']` 加入 `ALL_GROUPS` / `GROUP_TOOL_NAMES`（使 `KNOWN_CORE_NAMES` 覆盖它们，不会误落入未知自定义工具槽），**但严禁加入 `DYNAMIC_GROUPS`**（防止模型通过 `atelier_enable_tools` 在普通会话提权挂载 `mode_creator`）。
  - `skill_read` 一旦挂载至会话 `enabledToolGroups`，保持单调不移除（维持前缀稳定）。
- `apps/server/src/agent/skill-tools.ts`：
  - `createReadSkillTool(prompts)`：只读 `kind === 'general'` 且非 `off` 的 Skill。
  - `createSaveCreativeModeTool(prompts)`：复用 `PromptsService` 严格长度与总数校验；`overwrite: true` 时强制断言 `existing.kind === 'mode' && existing.trust === 'user'`，绝不允许覆写内置项或通用 Skill。
- `apps/server/src/agent/turn-context.ts`（**拆分防超 500 行**，当前 `agent-loop.service.ts` 已 491 行）：
  - 抽取回合准备逻辑（冻结 `modeSnapshot`、计算自动挂载工具组 `skill_read`/`mode_creator`、组装 4 层 `systemPrompt`）。
- [agent-loop.service.ts](file:///d:/dsh/comfy-atelier/apps/server/src/agent/agent-loop.service.ts)：
  - `getAllTools()` 无论 `allowMaterialize` 真假均包含 `atelier_read_skill` 与 `atelier_save_creative_mode`，由 `REACTIVE_ALLOWED_TOOLS`（放行 `atelier_read_skill`，拦截 `atelier_save_creative_mode`）控制执行权，确保 `runTurn` 与 `runReactiveTurn` 的 `tools[]` 前缀 100% 一致；
  - `runTurn` 在获取 `ConversationTurnLock` 且 **`resolvedInput.ok` 校验通过后**，再于同一条 `db.update(conversations)` 中冻结 `modeSnapshot` 并随后写入首条 `userRow`（确保失败的上传校验不会锁死空白会话）。
- [conversations.controller.ts](file:///d:/dsh/comfy-atelier/apps/server/src/chat/conversations.controller.ts)：
  - `POST /api/conversations`：未传 `modeId` 时取 `prompts.getEffectiveDefaultModeId()`；显式传 `modeId` 时校验合法性。
  - `PATCH /api/conversations/:id`：当 `body.modeId !== undefined` 时，**必须真正获取 `this.turnLock.tryAcquire(cleanId)`**（参照 `remove()`，失败返 `409`），在锁内同时检查 `messages` 数量为 0 **且** `existing.modeSnapshot === null`，否则抛出 `409 ConflictException('对话已开始，无法切换创作模式')`，并在 `finally` 释放锁，彻底消除与 `POST /chat` 的 TOCTOU 竞态。
- [llm.types.ts](file:///d:/dsh/comfy-atelier/apps/server/src/llm/llm.types.ts)、[deepseek.adapter.ts](file:///d:/dsh/comfy-atelier/apps/server/src/llm/deepseek.adapter.ts)、[gemini.adapter.ts](file:///d:/dsh/comfy-atelier/apps/server/src/llm/gemini.adapter.ts)、[context-compactor.ts](file:///d:/dsh/comfy-atelier/apps/server/src/agent/context-compactor.ts)：
  - 统一 `formatSkillInvokePrompt(part)`（转义 `name` 中的引号与换行）；
  - `context-compactor.ts` 同时在 `estimateReclaimableWeight()` 中计入 `part.type === 'skill_invoke' && part.body.length > toolResultCompactChars` 的体积，并在早于 `compactBeforeSeq` 时折叠为 `[已调用技能 /skillId（正文已折叠）]`。

---

## 五、前端实现计划（`apps/web`，对齐 DSH + 严格 ≤ 500 行 + 零边界违规）

### 5.1 API 与独立业务域 `apps/web/src/features/prompts/`
- 新增 `apps/web/src/api/prompts.ts`（复用 `requestJson`），挂载到 `api/client.ts`。
- `features/prompts/` 仅依赖 `components/`、`api/`、`@atelier/shared`（**严禁反向 import `settings`/`chat`/`layout`**，零循环依赖），通过 `features/prompts/index.ts` 暴露公共组件与 Hook：
  1. `usePromptsState.ts`（避免撑爆 `App.tsx`）：集中管理 `promptConfig`、`skills`、`pendingModeId`（当 `activeId === null` 时暂存模式）、`refreshPrompts()` 与更新操作。
  2. `ModePickerChip.tsx`（对标 DSH `AgentPresetSeat`）：仅在空白会话（`messages.length === 0`）且 `showModePicker === true` 且非 `mode-creator` 时渲染于欢迎区；`activeId === null` 时写入 `pendingModeId`，否则调 `api.updateConversation(activeId, { modeId })`。
  3. `ModeHeaderBadge.tsx`（对标 DSH `AgentPresetLabel`）：在 `TopStatusBar` 展示只读模式徽标（已有消息或处于 `mode-creator` 时显示；在 `mode-creator` 时额外提供「退出向导」快捷新建普通空白对话按钮）。
  4. `PromptsAndSkillsTab.tsx`（`SettingsModal` Tab「提示词与技能」，**挂载时懒加载**）：L0 只读折叠预览 + L1 系统提示词编辑与快捷模板 + L2 通用 Skills 3 档开关（`关闭`/`按需`/`常驻`）与 CRUD + 常驻字数预算提醒。
  5. `CreativeModesTab.tsx`（`SettingsModal` Tab「创作模式」，**挂载时懒加载**，忠实对齐 DSH `AgentPresetSection`）：
     - 顶部「在新建会话显示模式选择器」`Switch`；
     - 「内置模式」与「自定义模式」分组卡片；点击卡片主体设为默认（若当前停留在空白会话且 `activeConv.modeId !== 'mode-creator'`，同步应用到该空白会话）；
     - 内置提供只读查看 + 「复制为自定义」（`CopySkillModal`）；自定义提供编辑（`SkillEditorModal`）+ 复制 + `InlineConfirm` 删除；
     - 自定义分组末尾：**虚线「+ 通过对话创建新模式」卡**（关闭设置、调用 `createConversation(false, { modeId: 'mode-creator' })`）+ 「+ 手动新建模式」按钮。
  6. `SkillEditorModal.tsx` & `CopySkillModal.tsx`：复用 `<Modal>`（编辑默认 `closeOnBackdrop={false}`，只读查看设 `closeOnBackdrop`）。
  7. `SlashSkillMenu.tsx`（接入 `Composer.tsx`）：键入 `/` 弹出已启用通用 Skill 补全菜单（模糊过滤 + 方向键/Enter/Tab/Esc），插入 `/skill-id `。

### 5.2 存量文件瘦身与接线（严守 ≤ 500 行门禁）
- [SettingsModal.tsx](file:///d:/dsh/comfy-atelier/apps/web/src/features/settings/SettingsModal.tsx)（当前 427L）：先将 LLM 表单体抽离为同域 `LlmSettingsTab.tsx`；顶栏改为 `grid-cols-4`（`模型与对话` / `提示词与技能` / `创作模式` / `Embedding 引擎`），弹窗宽度设为 `size="2xl"`；底栏「保存设置」仅在 `llm` / `embedding` Tab 显示，`prompts` / `modes` Tab 仅显示「关闭」按钮（且懒加载不触碰既有 `SettingsModal.test.tsx` / `EmbeddingSettingsTab.test.tsx`）。
- [ChatTimeline.tsx](file:///d:/dsh/comfy-atelier/apps/web/src/features/chat/ChatTimeline.tsx)（当前 461L）：将空态欢迎屏（含 `ModePickerChip` 及 `mode-creator` 专属引导语/示例按钮）与 `SkillInvokePart` 卡片抽离为同域 `EmptyWelcomeView.tsx`；修正 `notices`-only 判断把 `skillInvokeParts` 纳入排除，防止纯 `/skill` 消息被误判；在 `atelier_save_creative_mode` 成功工具结果卡片上提供「用此模式新建对话」快捷按钮。
- [useChatSession.ts](file:///d:/dsh/comfy-atelier/apps/web/src/features/chat/useChatSession.ts)：
  - 扩展 `createConversation(skipInitialLoad, opts?: { modeId?: string })`，使 `sendMessage` 自动透传并清空 `pendingModeId`，`onStartModeCreator` 创建 `mode-creator` 会话；
  - 在 `sendMessage` 与 `onRemoteTurnEvent` 中监听 `ev.type === 'tool_call_end' && ev.name === 'atelier_save_creative_mode' && !ev.isError`，触发 `onSkillsMutated()` 立即刷新前端模式列表。

---

## 六、验证与自动化测试计划

1. **后端测试（`apps/server/test/prompts-and-modes.test.ts`）**：
   - 4 层提示词组装顺序校验（L0 剔除 `cwb://skill/workbench` 与 `comfyui_doctor` → L1 → L2 `pinned` & `on_demand` 按 id 升序 → L3 模式正文）；
   - `PATCH /api/conversations/:id` 空白会话可切换 `modeId`、并发锁保护与发出首条消息后返回 `409 Conflict`；
   - 首条消息冻结 `modeSnapshot`（输入校验失败时不冻结），后续修改/删除该自定义模式不影响运行中/历史会话；
   - `showModePicker=false` 强制使用 `free`、删除默认模式自动回退 `free`、跨类型单主键冲突 `409`、禁止编辑/删除内置项；
   - `/skill-id` 解析（中文标点/无空格直连中文、跳过围栏代码块、忽略 URL/路径、去重、最多 4 个）、`context-compactor` 对大体积 `skill_invoke` 的回收与折叠；
   - `atelier_read_skill` 与 `atelier_save_creative_mode` 权限边界（`mode_creator` 不可经 `atelier_enable_tools` 提权、Reactive 回合放行 `atelier_read_skill` 且拦截 `atelier_save_creative_mode`、`overwrite: true` 不可覆写通用 Skill 或内置项）。
2. **前端测试（`apps/web/src/features/prompts/PromptsAndModes.test.tsx`）**：
   - `ModePickerChip`（空白会话且 `showModePicker=true` 展示、`activeId === null` 走 `pendingModeId`）、`ModeHeaderBadge`（非空只读、`mode-creator` 退出向导）；
   - `CreativeModesTab`（点击设默认且不覆盖 `mode-creator` 会话、复制内置、编辑/删除自定义、虚线「通过对话创建新模式」卡）；
   - `PromptsAndSkillsTab`（L1 保存、L2 `off / on_demand / pinned` 切换与常驻字数提醒）；
   - `SlashSkillMenu`（`/` 触发、过滤、插入 `/skill-id `）与 `atelier_save_creative_mode` 工具成功后自动刷新模式列表。
3. **全仓门禁**：`pnpm lint`（0 error / 0 warning，全文件 ≤ 500 行，无 `module-boundaries` 违规）、`pnpm typecheck`、全量 server + web 单测（含全部 11 个更新 DDL 的存量测试与既有 `SettingsModal`/`EmbeddingSettingsTab`/`tool-loader` 测试）、`pnpm build`。
