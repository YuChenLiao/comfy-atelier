# M3-B 执行文档：前端知识库侧栏 + 对话 RAG 引用抽屉 + Embedding 设置控制台

本阶段（M3-B）在 M3-A 后端 RAG 能力之上补全前端交互闭环，严格保持主画布去噪边界与业务域高内聚/低耦合架构。

## 1. 交付模块

1. **API 客户端**（[apps/web/src/api/rag.ts](../apps/web/src/api/rag.ts)、[apps/web/src/api/client.ts](../apps/web/src/api/client.ts)）：
   - 封装 `getRagStatus`、`searchRag`、`syncRag`、`cancelRagSync` 4 个接口并挂载到统一 `api` 对象。
2. **右侧工作台第 4 个 Tab「知识库」**（`apps/web/src/features/knowledge/` + [RightPanelSlot.tsx](../apps/web/src/features/layout/RightPanelSlot.tsx)）：
   - [KnowledgePanel.tsx](../apps/web/src/features/knowledge/KnowledgePanel.tsx)：
     - 混合检索工作台（支持 `混合 RRF / 纯向量 / 纯词法`、来源筛选、`仅星标` 过滤与全宽展开双列展示），命中条目支持一键联动（工作流「填入对话」、素材/组合卡「查看详情」、成图配方「查看成图」）。
     - 仅在 `active === true` 且处于同步中/下载加载中时按 1.2s 自动轮询，切换 Tab 或卸载自动停表。
   - [KnowledgeIndexCard.tsx](../apps/web/src/features/knowledge/KnowledgeIndexCard.tsx)：展示当前 Embedding 模型状态、ONNX 下载进度、降级提示、4 类来源词法/向量覆盖进度条，以及「同步个人域」「全量向量化」「仅刷新词法」「中止同步」和快捷直达「Embedding 配置」。
3. **对话区 RAG 引用折叠抽屉**（[RagCitationsDrawer.tsx](../apps/web/src/features/chat/RagCitationsDrawer.tsx) + [ChatTimeline.tsx](../apps/web/src/features/chat/ChatTimeline.tsx)）：
   - 自动解析 `atelier_knowledge_search` 的 `tool_result`，默认折叠为轻量一行摘要（命中数、检索词、检索模式与耗时），展开展示降级提示与命中列表并支持一键直达工作流、素材详情或成图预览。
4. **设置弹窗「Embedding 引擎」Tab**（[EmbeddingSettingsTab.tsx](../apps/web/src/features/settings/EmbeddingSettingsTab.tsx) + [SettingsModal.tsx](../apps/web/src/features/settings/SettingsModal.tsx)）：
   - 双 Tab 切换（`模型与对话` / `Embedding 引擎`），支持 `initialTab` 从右侧知识库直达。
   - 覆盖 `local-onnx`（预设 `Xenova/bge-base-zh-v1.5`、`q8/fp16/fp32/q4` 量化、`hf-mirror.com` 镜像一键填入）、`gemini`、`openai-compat`（镜像后端 P0 URL+Key 成对绑定守卫与显式清除密钥 `apiKey: null`）与 `lexical-only`。
