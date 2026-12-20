# M2 上下文瘦身、按需工具加载与 Prefix Cache 稳定化

> 状态：已落地并过门禁（`pnpm check`）

## 核心设计

1. **废除 `lite / core / full` 档位**
   - 共享契约、HTTP API、`SettingsService`、`WorkbenchService` 与前端均移除 `ToolsetMode` / `toolset` / `defaultToolset`。
   - SQL DDL 保留 `conversations.toolset text NOT NULL DEFAULT 'lite'` 以兼容已有库；Drizzle Schema 移除该字段，新增 `enabled_tool_groups jsonb NOT NULL DEFAULT '[]'::jsonb` 与 `compact_before_seq bigint NOT NULL DEFAULT 0`（均附幂等 `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`）。
2. **极简 5 工具核心 + 会话级单调按需加载（`apps/server/src/agent/tool-loader.ts`）**
   - 新会话起步仅 5 个工具：固定 4 个高频核心（`comfyui_workflow` / `comfyui_run` / `comfyui_runs` / `comfyui_rerun`）+ 固定第 5 位 `atelier_enable_tools`（永不移除，保证扩展组挂载严格为纯尾部追加）。
   - 动态扩展组（模型经 `atelier_enable_tools` 申领）：`batch`（`comfyui_run_batch`）、`edit`（`comfyui_workflow_edit` / `comfyui_node_search` / `comfyui_doctor`）、`materials`（7 个素材与 Danbooru 工具）。
   - 确定性自动挂载组（0 额外轮次，扫描原始 DB 消息，删除资产/素材后仍单调保留）：`asset_inspect`（`atelier_inspect_asset`）、`material_inspect`（`atelier_inspect_material`）。
   - `buildSystemPrompt()` 统一为单份提示词，过滤掉 `@cwb/core` `WORKBENCH_LITE_SKILL_BODY` 中“先调 `comfyui_doctor`”的首行指令。
3. **Reactive 自动简评回合前缀对齐 + 硬只读安全**
   - Reactive 回合复用字节级一致的 `buildSystemPrompt()`、`tools[]`（只读不写库）与 `conv.compactBeforeSeq`（不推进水位线），吃满 Prefix Cache。
   - `NoticePart` 在 DeepSeek / Gemini 适配器中通过共享 `formatNoticeText()` 输出完全一致的文本。
   - 执行层 `resolveTool` 严格按 `REACTIVE_ALLOWED_TOOLS` + `getAllTools(false)`（`allowMaterialize: false`）硬拦截，`atelier_enable_tools` 与所有写/生图工具一律返回 `tool_not_allowed`。
4. **水位线式历史投影折叠（`apps/server/src/agent/context-compactor.ts`）**
   - 数据库 `messages.parts` 永远保留原文；仅在用户回合 step 0 之前评估是否推进 `compact_before_seq`（工具循环内与 Reactive 回合禁止推进）。
   - 仅统计**非纯 `notice`** 的用户消息并合并连续用户消息，默认保留最近 2 个完整用户回合原样透传；`candidateMessageCount >= 16` 仅统计未折叠候选区间 `(currentCompactBeforeSeq, candidateSeq]`。
   - 对 `seq <= compact_before_seq` 的消息：超 1200 字符的 `tool_result` 确定性折成固定键顺序紧凑摘要；Gemini 对 `image` / `asset_ref` / `material_ref`（含同素材跨新旧消息场景）跳过 `inlineData`。
   - DeepSeek 适配器仅对当前未结束回合工具链保留 `reasoning_content`，剥离已完成旧回合的 `reasoning_content`；Gemini 保留 `thoughtSignature` 完整不动。
