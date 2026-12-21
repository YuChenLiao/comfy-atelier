# M5-B 实施方案：个人画师记忆自进化闭环（人类审批记忆提案 + 灯箱直达 OC 素材晋升）

> 状态：已完成（已通过架构子代理源码级评审）
> 范围：`packages/shared` + `apps/server`（`MemoryModule`、`WorkflowsService`、`AgentModule`、`ChatModule`）+ `apps/web`（`features/memory`、`features/chat`、`features/runs`、`features/materials`）

---

## 1. 目标与核心闭环

1. **Human-Approved 记忆沉淀提案（绝不静默改知识）**
   - Agent 通过动态工具组 `'memory'` 中的 `atelier_propose_memory_update` 提交结构化记忆更新提案，统一覆盖三类目标：
     - `workflow_skill`：工作流 `<id>.skill.md` 追加或替换调参经验（附乐观锁 hash 校验与 16 KB UTF-8 上限）；
     - `skill_reference`：自定义通用 Skill 或创作模式的 `references/*.md` 参考文档（拒绝修改内置/隐藏条目）；
     - `personal_material`：将满意成图（或纯提示词）一键提案为个人素材库 / 原创角色（OC）条目。
   - 聊天流内渲染 `MemoryProposalCard`，支持预览、**确认前内联编辑**、409 hash 冲突展示与强制覆盖、以及忽略；确认写入后自动触发目标服务的 `onChanged` 钩子驱动 `RagIngestionService` 增量重索引，并实时刷新前端右侧面板。
2. **灯箱直达「存为 OC / 素材」与智能标签预填**
   - 在 `ArtifactLightbox` / `LightboxModalHost` 同时兼容 `asset` 与 `run` 灯箱，一键打开 `PersonalMaterialModal`；
   - `PersonalMaterialModal` 从 `fromAsset.positivePrompt` 自动清洗提取去重标签（过滤 LoRA 语法、权重括号与通用质量词），并在 `character` 角色下默认两段分类 `['原创角色', 'OC']`。

---

## 2. 子代理评审收敛的关键红线

1. **工作流 Skill 乐观锁闭环**：`WorkflowsService.getSkillSnapshot(id)` 不走网络探测；`approveProposal` 显式比对 `current.skillHash !== payload.baseSkillHash`（补齐空初始 hash 绕过），并按 UTF-8 字节校验 `16 * 1024` 上限。
2. **文件体积余量治理**：前置从 `ChatTimeline.tsx` 抽出 `UserMessageBubble.tsx`、从 `App.tsx` 抽出 `useAppMediaHandlers.ts`、将自动工具组检查收纳进 `turn-context.ts`，确保全仓 ≤ 500 行。
3. **首回合 SSE 竞态与跨会话隔离**：`tool_call_end` 即时 upsert 提案；`memory_proposal_updated` 加入 `stampTurnId` 白名单并在 `useConversationEvents` 优先拦截；按 `activeIdRef.current === proposal.conversationId` 严格隔离。
4. **资产与路径安全**：`personal_material` 永不信任 LLM 传入路径，一律经 `assetId` / `promptId + artifactIndex` + `resolveAuthorizedRunArtifactImage` 推导，补 ingest 后按精确 `filePath` 匹配并校验 `fs.existsSync`。

---

## 3. 验收清单

- [x] 后端 `apps/server/test/memory-proposals.test.ts`：覆盖三类提案审批/拒绝、空初始 hash 409 与强制覆盖、16KB 字节校验、内置 Skill 拒绝、大小写路径覆盖、`promptId` 自动补 ingest、防回收站/越权、并发审批/拒绝串行锁、工具缺失 `sessionId` 拒绝。
- [x] 前端 `apps/web/src/features/memory/MemoryProposalCard.test.tsx`：覆盖三类卡片渲染、内联编辑后审批、409 冲突强制覆盖、忽略与 `extractSmartTagsFromPrompt` 单测。
- [x] 全量门禁 `pnpm check` 绿灯（0 errors / 0 warnings）。
