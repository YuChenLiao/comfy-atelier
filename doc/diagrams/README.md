# Comfy Atelier 调度与状态流转图（大字版）

> 基于调度与状态流转修复后的当前实现绘制。

建议按 `01 → 04` 阅读：

1. **调度全景**：先看聊天回合与出图后台任务如何解耦。
2. **Agent 回合状态流**：展开一次 `/chat` 内从参数校验、会话互斥锁、推理、工具闭合到唯一终态的完整阶段。
3. **生成任务状态机**：展开 `queued / running / done / failed / cancelled / unknown` 的单调迁移与续查恢复。
4. **三份状态视图与同步收敛**：看 Core 内存、`RunSyncService` 后台投影、Atelier DB 与 `RunCard` 之间如何收敛。

## 01 · 调度全景

![Comfy Atelier 调度全景](png/01-scheduling-overview.png)

## 02 · Agent 回合状态流

![Agent 回合状态流](png/02-agent-turn-state.png)

## 03 · 生成任务状态机

![生成任务状态机](png/03-generation-run-state.png)

## 04 · 三份状态视图与同步缺口

![三份状态视图与同步缺口](png/04-state-sync-gaps.png)

## 维护

图片由 [generate_diagrams.py](generate_diagrams.py) 使用 Pillow 直接绘制，不依赖 Mermaid 或浏览器。修改文字、配色或坐标后重新运行：

```powershell
python doc/diagrams/generate_diagrams.py
```

输出文件位于 `doc/diagrams/png/`，当前为 2700px 宽、1.5× 密度的 PNG。
