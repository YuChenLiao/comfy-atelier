# M3-A 执行文档：PostgreSQL + pgvector Agentic 多模态混合 RAG 后端

本阶段（M3-A）落地 Comfy Atelier 的后端知识检索与向量基础设施，为 M3-B 前端引用抽屉与设置控制台提供完整 API 与可评测基线。

## 1. 架构总览

- **共享契约**：[packages/shared/src/rag.ts](../packages/shared/src/rag.ts) 定义 `RagSourceType`、`EmbeddingProviderKind`、`RagSearchRequest/Response`、`RagStatusResponse`、`RagSyncProgress` 与可选 `PublicSettings.embedding`。
- **条件化 PG Schema & DDL**：
  - `rag_chunks` 基表（`id`, `source_type`, `source_id`, `pack`, `title`, `content`, `search_text`, `metadata`, `content_hash`, `embedding_model`, `updated_at`）在 `INIT_DDL` 中无条件创建。
  - `ensureRagExtensionDdl()` 按扩展能力条件追加：`pgvector=true` 时创建 `embedding vector(768)` 列与 HNSW 索引（`vector_cosine_ops`, `m=16, ef_construction=64`）；`pgTrgm=true` 时创建 `search_text gin_trgm_ops` 索引。
  - Drizzle `ragChunks` 表定义刻意省略 `embedding` 列，避免无 `pgvector` 环境崩溃与常规 hash 同步反序列化开销。
- **多后端 Embedding 引擎（`apps/server/src/rag/embedding/`）**：
  - 默认 `local-onnx`：`@huggingface/transformers` 懒加载 `Xenova/bge-base-zh-v1.5`（`dtype: 'q8'`，原生 768 维），缓存至 `data/models`，支持 `HF_ENDPOINT` 镜像；BGE-zh 查询侧自动加指令前缀。
  - 可选 `gemini`（`@google/genai` `outputDimensionality: 768`，支持已授权资产图片多模态 embedding）、`openai-compat`（严格遵守 P0 URL+Key 成对绑定红线）、`lexical-only`。
  - 统一 `normalizeVectorTo768()` 契约与 `embedding_model` 跨模型隔离，防止不同向量空间混检。
- **4 类数据源与增量同步（`RagChunksBuilder` + `RagIngestionService`）**：
  - 数据源：`workflow`（工作流 IO/预设/Skill）、`material_entry` & `material_collection`（个人 PG 库 + 内置包分页拉满绕过 `MAX_LIMIT=100` 截断）、`asset_recipe`（非回收站星标/有参数资产配方）。
  - 事件驱动单向钩子：通过 `AssetsService` / `MaterialsService` / `WorkflowsService` 的 `onChanged()` 与 `tool-step-runner.ts` 防抖触发，无 `forwardRef` 循环依赖。
  - 两阶段流水线：先秒级 `content_hash` 词法入库，再按 `batchSize = 16` + `setImmediate` 让出事件循环的可中断分批向量化；`onModuleDestroy()` 安全中止。
- **前置过滤 Hybrid RRF 检索（`RagSearchService`）**：
  - 两路共享同一 SQL 前置过滤（`sources`、`pack`、`enabledOnly`、`starredOnly`、`inputKind` JSONB `@>`）。
  - 向量路：`embedding IS NOT NULL AND embedding_model = $tag` 按余弦距离取 Top-30。
  - 词法路：中英拆词（含中文 2-gram）`ILIKE` + `pg_trgm` `GREATEST(word_similarity, similarity)` 取 Top-30，解决 `pg_trgm` 短中文召回断崖。
  - RRF 融合（$k = 60$）输出结构化 `hits` 与 `matchedBy: 'hybrid' | 'vector' | 'lexical'`。
- **Agentic RAG 原生工具**：
  - `atelier_knowledge_search` 纳入 `BASE_TOOL_NAMES`（固定位于 `atelier_enable_tools` 之前，新会话常驻 7 工具）并放行于 `REACTIVE_ALLOWED_TOOLS`，保持 KV Prefix Cache 稳定。

## 2. REST API

- `GET /api/rag/status`：返回扩展状态、Embedding 模型状态、4 类来源词法/向量覆盖率及同步进度。
- `POST /api/rag/search`：执行混合/纯向量/纯词法检索（支持 `imageAssetId`）。
- `POST /api/rag/sync`：触发 `personal | builtin | all` 词法或向量同步（支持 `?await=1`）。
- `POST /api/rag/sync/cancel`：中断进行中的批量向量化。

## 3. 离线评测 CLI

```powershell
# 离线快速语义 Mock 评测（30 条双语 Query，输出 Lexical vs Vector vs Hybrid Recall@5 / MRR / P95）
pnpm --filter @atelier/server eval:rag -- --mock

# 使用真实本地 ONNX 模型（Xenova/bge-base-zh-v1.5 q8）评测
pnpm --filter @atelier/server eval:rag
```
