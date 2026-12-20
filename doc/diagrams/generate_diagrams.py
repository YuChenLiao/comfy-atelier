"""Generate the large-print scheduling and state diagrams for Comfy Atelier.

The diagrams are drawn directly with Pillow so they render consistently without
a browser, Mermaid CLI, or external fonts. Edit the coordinates/content below
and run this script again:

    python doc/diagrams/generate_diagrams.py
"""

from __future__ import annotations

import math
from pathlib import Path
from typing import Sequence

from PIL import Image, ImageDraw, ImageFont


ROOT = Path(__file__).resolve().parent
OUT_DIR = ROOT / "png"
OUT_DIR.mkdir(parents=True, exist_ok=True)

SCALE = 1.5

BG = "#F6F3EC"
INK = "#172033"
MUTED = "#586678"
WHITE = "#FFFFFF"
LINE = "#334155"
RED = "#B42318"
RED_DARK = "#7A1A12"

FONT_REGULAR = r"C:\Windows\Fonts\msyh.ttc"
FONT_BOLD = r"C:\Windows\Fonts\msyhbd.ttc"
FONT_MONO = r"C:\Windows\Fonts\consola.ttf"


TONES: dict[str, dict[str, str]] = {
    "blue": {"fill": "#EEF4FF", "border": "#2F6FED", "title": "#1746B3"},
    "violet": {"fill": "#F3EFFF", "border": "#6D42D9", "title": "#5030B5"},
    "teal": {"fill": "#EAF8F5", "border": "#0E8B83", "title": "#0A665F"},
    "orange": {"fill": "#FFF3E8", "border": "#D45A17", "title": "#A33E08"},
    "slate": {"fill": "#F1F5F9", "border": "#64748B", "title": "#334155"},
    "green": {"fill": "#EAF8F0", "border": "#148A52", "title": "#0F6B40"},
    "red": {"fill": "#FDEDEA", "border": "#C0352B", "title": "#9D2A22"},
    "amber": {"fill": "#FFF6DD", "border": "#C27A0A", "title": "#8A5600"},
    "yellow": {"fill": "#FFF9DB", "border": "#CA8A04", "title": "#805E00"},
    "white": {"fill": "#FFFFFF", "border": "#94A3B8", "title": "#1F2937"},
}


def cubic(p0, p1, p2, p3, steps: int = 36) -> list[tuple[float, float]]:
    pts: list[tuple[float, float]] = []
    for i in range(steps + 1):
        t = i / steps
        u = 1 - t
        pts.append(
            (
                u**3 * p0[0] + 3 * u**2 * t * p1[0] + 3 * u * t**2 * p2[0] + t**3 * p3[0],
                u**3 * p0[1] + 3 * u**2 * t * p1[1] + 3 * u * t**2 * p2[1] + t**3 * p3[1],
            )
        )
    return pts


class Diagram:
    def __init__(self, width: int, height: int, *, part: str, title: str, subtitle: str):
        self.width = width
        self.height = height
        self.image = Image.new("RGB", (int(width * SCALE), int(height * SCALE)), BG)
        self.draw = ImageDraw.Draw(self.image)
        self._fonts: dict[tuple[int, bool, bool], ImageFont.FreeTypeFont] = {}
        self._text(60, 31, part.upper(), 22, "#A56527", bold=True)
        self._text(60, 64, title, 54, INK, bold=True)
        self._text(61, 139, subtitle, 27, MUTED)

    def font(self, size: int, *, bold: bool = False, mono: bool = False) -> ImageFont.FreeTypeFont:
        key = (size, bold, mono)
        if key not in self._fonts:
            if mono:
                path = FONT_MONO
            else:
                path = FONT_BOLD if bold else FONT_REGULAR
            self._fonts[key] = ImageFont.truetype(path, int(round(size * SCALE)))
        return self._fonts[key]

    def _text(
        self,
        x: float,
        y: float,
        text: str,
        size: int = 26,
        color: str = INK,
        *,
        bold: bool = False,
        mono: bool = False,
        anchor: str = "la",
    ) -> None:
        self.draw.text(
            (x * SCALE, y * SCALE),
            text,
            font=self.font(size, bold=bold, mono=mono),
            fill=color,
            anchor=anchor,
        )

    def width_of(self, text: str, size: int, *, bold: bool = False, mono: bool = False) -> float:
        return self.draw.textlength(text, font=self.font(size, bold=bold, mono=mono)) / SCALE

    def wrap(self, text: str, max_width: float, size: int, *, bold: bool = False, mono: bool = False) -> list[str]:
        lines: list[str] = []
        for raw in text.split("\n"):
            if raw == "":
                lines.append("")
                continue
            current = ""
            for token in raw:
                trial = current + token
                if current and self.width_of(trial, size, bold=bold, mono=mono) > max_width:
                    lines.append(current.rstrip())
                    current = token.lstrip()
                else:
                    current = trial
            if current:
                lines.append(current.rstrip())
        return lines

    def panel(self, x, y, w, h, fill: str, outline: str | None = None, radius: int = 28, width: int = 2):
        self.draw.rounded_rectangle(
            (int(x * SCALE), int(y * SCALE), int((x + w) * SCALE), int((y + h) * SCALE)),
            radius=int(radius * SCALE),
            fill=fill,
            outline=outline,
            width=int(width * SCALE) if outline else 1,
        )

    def box(
        self,
        x,
        y,
        w,
        h,
        title: str,
        items: Sequence[str | tuple[str, str]],
        tone: str = "white",
        *,
        title_size: int = 31,
        body_size: int = 26,
        radius: int = 18,
        shadow: bool = True,
        title_color: str | None = None,
        item_gap: int = 3,
    ) -> None:
        t = TONES[tone]
        if shadow:
            self.draw.rounded_rectangle(
                (
                    int((x + 4) * SCALE),
                    int((y + 6) * SCALE),
                    int((x + w + 4) * SCALE),
                    int((y + h + 6) * SCALE),
                ),
                radius=int(radius * SCALE),
                fill="#E5DED2",
            )
        self.draw.rounded_rectangle(
            (int(x * SCALE), int(y * SCALE), int((x + w) * SCALE), int((y + h) * SCALE)),
            radius=int(radius * SCALE),
            fill=t["fill"],
            outline=t["border"],
            width=int(3 * SCALE),
        )
        title_col = title_color or t["title"]
        title_lines = self.wrap(title, w - 42, title_size, bold=True)
        ty = y + 15
        for tl in title_lines:
            self._text(x + 22, ty, tl, title_size, title_col, bold=True)
            ty += title_size * 1.22
        cy = ty + 8
        for item in items:
            color = INK
            text = item
            if isinstance(item, tuple):
                text, color = item
            bullet = text.startswith("• ")
            if bullet:
                content = text[2:]
                tx = x + 49
                max_w = w - 70
                self.draw.ellipse(
                    (
                        int((x + 25) * SCALE),
                        int((cy + body_size * 0.48) * SCALE),
                        int((x + 35) * SCALE),
                        int((cy + body_size * 0.48 + 10) * SCALE),
                    ),
                    fill=color,
                )
            else:
                content = text
                tx = x + 23
                max_w = w - 46
            wrapped = self.wrap(content, max_w, body_size)
            for line in wrapped:
                self._text(tx, cy, line, body_size, color)
                cy += body_size * 1.38
            cy += item_gap
        if cy > y + h - 6:
            safe_title = title.encode("ascii", "backslashreplace").decode("ascii")
            print(f"  [overlap?] {safe_title}: content ends {cy:.1f}, box ends {y + h:.1f}")

    def centered_state(self, x, y, w, h, name: str, cn: str, tone: str, *, name_size: int = 39, cn_size: int = 27):
        t = TONES[tone]
        self.draw.rounded_rectangle(
            (int((x + 4) * SCALE), int((y + 6) * SCALE), int((x + w + 4) * SCALE), int((y + h + 6) * SCALE)),
            radius=int(24 * SCALE),
            fill="#E5DED2",
        )
        self.draw.rounded_rectangle(
            (int(x * SCALE), int(y * SCALE), int((x + w) * SCALE), int((y + h) * SCALE)),
            radius=int(24 * SCALE),
            fill=t["fill"],
            outline=t["border"],
            width=int(4 * SCALE),
        )
        self._text(x + w / 2, y + h * 0.39, name, name_size, t["title"], bold=True, mono=True, anchor="mm")
        self._text(x + w / 2, y + h * 0.74, cn, cn_size, t["title"], bold=True, anchor="mm")

    def pill(self, x, y, w, h, text: str, *, fill: str, outline: str, color: str, size: int = 26, bold: bool = True):
        self.draw.rounded_rectangle(
            (int(x * SCALE), int(y * SCALE), int((x + w) * SCALE), int((y + h) * SCALE)),
            radius=int(h * SCALE / 2),
            fill=fill,
            outline=outline,
            width=int(2.5 * SCALE),
        )
        self._text(x + w / 2, y + h / 2, text, size, color, bold=bold, anchor="mm")

    def label(
        self,
        x,
        y,
        text: str,
        *,
        size: int = 24,
        fg: str = INK,
        bg: str | None = BG,
        bold: bool = True,
        mono: bool = False,
        pad_x: int = 8,
        pad_y: int = 3,
    ):
        w = self.width_of(text, size, bold=bold, mono=mono)
        anchor = "mm"
        if bg is not None:
            self.draw.rounded_rectangle(
                (
                    int((x - w / 2 - pad_x) * SCALE),
                    int((y - size * 0.62 - pad_y) * SCALE),
                    int((x + w / 2 + pad_x) * SCALE),
                    int((y + size * 0.62 + pad_y) * SCALE),
                ),
                radius=int(8 * SCALE),
                fill=bg,
            )
        self._text(x, y, text, size, fg, bold=bold, mono=mono, anchor=anchor)

    @staticmethod
    def _dash(a, b, dash: float, gap: float):
        dx, dy = b[0] - a[0], b[1] - a[1]
        length = math.hypot(dx, dy)
        if length == 0:
            return
        ux, uy = dx / length, dy / length
        pos = 0.0
        while pos < length:
            end = min(pos + dash, length)
            yield (a[0] + ux * pos, a[1] + uy * pos), (a[0] + ux * end, a[1] + uy * end)
            pos += dash + gap

    def arrow(
        self,
        points: Sequence[tuple[float, float]],
        *,
        color: str = LINE,
        width: float = 4,
        dashed: bool = False,
        head: float = 16,
        dash: float = 13,
        gap: float = 9,
    ) -> None:
        pts = [(p[0] * SCALE, p[1] * SCALE) for p in points]
        tip = pts[-1]
        prev = pts[-2]
        angle = math.atan2(tip[1] - prev[1], tip[0] - prev[0])
        head_px = head * SCALE
        base = (tip[0] - math.cos(angle) * head_px, tip[1] - math.sin(angle) * head_px)
        # Keep the line under the filled arrowhead.
        body = [*pts[:-1], (tip[0] - math.cos(angle) * head_px * 0.72, tip[1] - math.sin(angle) * head_px * 0.72)]
        w = max(1, int(round(width * SCALE)))
        if dashed:
            for a, b in zip(body, body[1:]):
                for da, db in self._dash(a, b, dash * SCALE, gap * SCALE):
                    self.draw.line([da, db], fill=color, width=w)
        else:
            self.draw.line(body, fill=color, width=w, joint="curve")
            # round caps make elbows look cleaner
            r = w / 2
            for px, py in body:
                self.draw.ellipse((px - r, py - r, px + r, py + r), fill=color)
        perp = angle + math.pi / 2
        half = head_px * 0.58
        p1 = (tip[0] - math.cos(angle) * head_px + math.cos(perp) * half, tip[1] - math.sin(angle) * head_px + math.sin(perp) * half)
        p2 = (tip[0] - math.cos(angle) * head_px - math.cos(perp) * half, tip[1] - math.sin(angle) * head_px - math.sin(perp) * half)
        self.draw.polygon([tip, p1, p2], fill=color)

    def dot(self, x, y, r, fill):
        self.draw.ellipse(
            (int((x - r) * SCALE), int((y - r) * SCALE), int((x + r) * SCALE), int((y + r) * SCALE)),
            fill=fill,
        )

    def save(self, filename: str) -> Path:
        path = OUT_DIR / filename
        self.image.save(path, optimize=True)
        print(f"wrote {path}  ({self.image.width}x{self.image.height})")
        return path


def figure_overview() -> Diagram:
    d = Diagram(
        1800,
        1040,
        part="调度图 01 / 04 · 全景",
        title="Comfy Atelier 调度全景",
        subtitle="一次聊天请求如何触发生图，以及结果如何回到界面（调度与状态流转修复后）",
    )

    # ── 同步链路 ──────────────────────────────────────────────────────────
    d.panel(42, 194, 1716, 346, "#EEF4FF", "#D5E2FB")
    d.panel(42, 586, 1716, 392, "#FFF7ED", "#F3D4B4")
    d._text(68, 210, "① 同步链路 · 一次 POST /chat 的聊天回合", 24, "#1D4ED8", bold=True)
    y, h = 250, 220
    d.box(
        64, y, 340, h, "浏览器发起", [
            "• sendMessage()",
            "• 无会话则先创建",
            "• fetch SSE + abort",
        ], "blue", body_size=26, item_gap=2
    )
    d.box(
        454, y, 345, h, "ChatController 接单", [
            "• parseChatRequest 校验",
            "• 非法 JSON → 直接 400",
            "• 合法 → 200 SSE + abort",
        ], "teal", body_size=23, item_gap=1
    )
    d.box(
        849, y, 420, h, "AgentLoop 流式推理", [
            "• LLMAdapter.streamTurn",
            "• 文本/思考 delta → SSE",
            "• assistant 消息落库",
            "• 无 tool_calls → 结束",
        ], "violet", body_size=25, item_gap=1
    )
    d.box(
        1319, y, 415, h, "执行工具（最多 10 步）", [
            "• 顺序 await 每个 tool_call",
            "• run / rerun / run_batch",
            "• 有 promptId → 登记运行",
            "• 有工具结果 → 回到推理",
        ], "violet", body_size=25, item_gap=1
    )
    for x1, x2 in ((404, 454), (799, 849), (1269, 1319)):
        d.arrow([(x1, 355), (x2, 355)], color=LINE, width=4.5, head=15)
    d.pill(
        66, 484, 1370, 36,
        "SSE 事件：turn_start · reasoning_delta · text_delta · message_committed · run_registered · turn_error · turn_end",
        fill="#FFFFFF", outline="#B7CDF8", color="#234A9A", size=22, bold=False,
    )

    # 出图工具 → 后台任务
    d.arrow(
        [(1680, 470), (1680, 565), (266, 565), (266, 644)],
        color="#C4490B", width=5.5, head=18,
    )
    d.label(
        860, 565,
        "出图工具提交 ComfyUI → 立即返回 promptId（默认 async，回合可结束）",
        size=26, fg="#A33E08", bg=BG,
    )

    # ── 异步链路 ──────────────────────────────────────────────────────────
    d._text(540, 601, "② 异步链路 · 出图任务与轮询（位于 SSE 请求生命周期之外）", 24, "#9A4212", bold=True)
    y2, h2 = 642, 244
    d.box(
        64, y2, 400, h2, "@cwb/core 后台", [
            "• ComfyUI 提交得 promptId",
            "• watcher 轮询队列 / 进度",
            "• 预览帧只留在内存",
            "• 收产物写 artifacts",
        ], "orange", body_size=25, item_gap=1,
    )
    d.box(
        500, y2, 455, h2, "两份状态存储 + 事件同步", [
            "• 内存 RunRegistry：读取优先",
            "• runs.json：节流落盘",
            "• Atelier DB：generation_runs",
            ("• 订阅 subscribe() 实时投影 + 对账", "#0F6B40"),
        ], "slate", body_size=24, item_gap=1,
    )
    d.box(
        985, y2, 385, h2, "状态查询与控制 API", [
            "• GET /status（严格只读）",
            "• POST /recheck（手动续查）",
            "• POST /cancel（主动取消）",
            "• POST /rerun（0-Token 重跑）",
        ], "teal", body_size=23, item_gap=1,
    )
    d.box(
        1395, y2, 360, h2, "RunCard 轮询", [
            "• 1.5s 轮询，出错指数退避",
            "• 终态 / unknown 停轮询",
            "• 404 立刻停不重试",
            ("• unknown 可手动重新核对", "#0F6B40"),
        ], "blue", body_size=22, item_gap=1,
    )
    d.arrow([(464, 760), (498, 760)], color="#A33E08", width=4.5, head=15)
    d.arrow([(955, 760), (983, 760)], color="#A33E08", width=4.5, head=15)
    d.arrow([(1370, 760), (1393, 760)], color="#A33E08", width=4.5, head=15)
    d.pill(
        66, 902, 1660, 42,
        "已接入 @cwb/core 0.11.3：事件驱动投影 · 卡片取消与 0-Token 重跑 · 按需工具加载 · 多会话流式隔离（后续 M2+：自动唤醒 / SSE 推送）",
        fill="#EAF8F0", outline="#86EFAC", color="#0F6B40", size=22,
    )
    return d


def figure_agent_turn() -> Diagram:
    d = Diagram(
        1800,
        1110,
        part="调度图 02 / 04 · 聊天回合",
        title="Agent 回合状态流（一次 /chat 请求）",
        subtitle="源码中没有单独的 turn 状态枚举；这里是单次 runTurn() 的执行阶段，最多 10 步",
    )

    # 第一行：进入回合 → 流式推理 → 落库 assistant
    d.box(
        52, 220, 260, 170, "① 接到请求", [
            "• 校验 JSON → 400",
            "• 合法再开 SSE",
            "• 获取回合互斥锁",
        ], "blue", title_size=27, body_size=22, item_gap=0,
    )
    d.box(
        342, 200, 355, 214, "② 准备回合", [
            "• 校验会话 / 上传ID",
            "• 更新会话，写 user",
            "• emit turn_start",
            "• 载入历史、清洗、选工具",
        ], "violet", title_size=30, body_size=24, item_gap=1,
    )
    d.box(
        727, 200, 405, 214, "③ 流式推理 STREAM", [
            "• LLMAdapter.streamTurn",
            "• reasoning / text → SSE",
            "• 收集文本 / 思考 / tool_calls",
            "• 流结束后再落库",
        ], "violet", title_size=30, body_size=24, item_gap=1,
    )
    d.box(
        1162, 200, 590, 214, "④ 落库 assistant 消息", [
            "• 组装 reasoning / text / tool_call",
            "• 有内容 → INSERT assistant",
            "• emit message_committed",
            "• history.push(新 assistant 消息)",
        ], "blue", title_size=30, body_size=24, item_gap=1,
    )
    d.arrow([(312, 307), (340, 307)], color=LINE, width=4.5, head=15)
    d.arrow([(697, 307), (725, 307)], color=LINE, width=4.5, head=15)
    d.arrow([(1132, 307), (1160, 307)], color=LINE, width=4.5, head=15)

    # 第二行：判断 → 工具 → loop back
    d.box(
        1232, 484, 470, 150, "⑤ 判断退出条件", [
            "• abort？ 或 pendingCalls 为空？",
            "① 是 → 结束  ② 否 → 执行工具",
        ], "yellow", title_size=30, body_size=25, item_gap=3,
    )
    d.box(
        785, 486, 405, 204, "⑥ 执行工具", [
            "• 逐个 await 执行工具",
            "• 传 args / callId / signal",
            "• emit 开始 / 结束 / 进度",
            ("• abort → 补齐 cancelled 结果", "#0F6B40"),
        ], "teal", title_size=30, body_size=23, item_gap=1,
    )
    d.box(
        200, 486, 520, 204, "⑦ 写工具结果", [
            "• 仅新提交 promptId → 单调登记",
            "• emit run_registered",
            "• 成对闭合写入 role=tool",
            "• history.push + message_committed",
        ], "teal", title_size=30, body_size=24, item_gap=1,
    )
    d.arrow([(1460, 414), (1460, 482)], color=LINE, width=4.5, head=15)
    d.label(1545, 676, "是 / abort", size=24, fg="#805E00", bg=BG)
    d.arrow([(1467, 634), (1467, 718)], color="#148A52", width=4.5, head=16)
    d.arrow([(1230, 560), (1193, 560)], color="#C27A0A", width=4.5, head=15)
    d.label(1212, 526, "否", size=25, fg="#805E00", bg=BG)
    d.arrow([(785, 572), (723, 572)], color=TEAL_LINE, width=4.5, head=15)
    # step+1 回到 LLM
    d.arrow([(480, 486), (480, 448), (930, 448), (930, 417)], color="#0E8B83", width=4.5, head=16)
    d.label(690, 448, "step + 1 → 回到 ③（最多 10 步）", size=24, fg="#0A665F", bg=BG)

    # 终点与异常
    d.box(
        1255, 720, 435, 145, "⑧ 回合结束", [
            "• emit turn_end",
            "• 正常 / aborted:true",
        ], "green", title_size=30, body_size=25, item_gap=2,
    )
    d.box(
        740, 716, 460, 180, "异常出口", [
            "• try 内任一步抛错",
            "• emit turn_error + turn_end",
            "• abort：只发 turn_end(aborted)",
        ], "red", title_size=30, body_size=24, item_gap=1,
    )
    d.box(
        52, 716, 680, 180, "已修复：取消时成对闭合工具结果", [
            "• 流式或工具循环中 abort 均不留悬空 callId",
            "• 未执行工具补写 cancelled tool_result 落库",
            "• messages.seq 保证同毫秒顺序稳定",
        ], "green", title_size=29, body_size=24, item_gap=1,
    )
    d.arrow([(905, 690), (905, 714)], color="#148A52", width=4, dashed=True, head=14)

    # 底部：实现层面的保证
    d.panel(52, 920, 1700, 164, "#EAF8F0", "#86EFAC", radius=24)
    d._text(76, 934, "读图补充 · 当前实现的调度契约（已落地）", 25, "#0F6B40", bold=True)
    left = [
        "• 同会话由 ConversationTurnLock 串行化；活跃期间并发 /chat 返 turn_in_progress、DELETE 返 409",
        "• 达到 MAX_TOOL_STEPS(10) 且仍执行工具时显式发 turn_error(max_tool_steps) 再 turn_end",
    ]
    right = [
        "• 全链路位于 try/finally 内，已接受 SSE 恰好发一次 turn_end",
        "• 客户端检测缺失 turn_end 抛 StreamInterruptedError，保留草稿与半截输出",
    ]
    for i, line in enumerate(left):
        d._text(78, 977 + i * 39, line, 24, INK)
    for i, line in enumerate(right):
        d._text(900, 977 + i * 39, line, 24, INK)
    return d


TEAL_LINE = "#0E8B83"


def figure_generation_state() -> Diagram:
    d = Diagram(
        1800,
        1080,
        part="调度图 03 / 04 · 出图任务",
        title="生成任务状态机",
        subtitle="状态名同时存在于 core RunRegistry、runs.json 与 Atelier generation_runs；unknown 不是终态",
    )

    # 状态节点
    d.centered_state(180, 275, 270, 130, "queued", "排队中", "amber")
    d.centered_state(650, 275, 270, 130, "running", "执行中", "blue")
    d.centered_state(1230, 205, 320, 116, "done", "完成", "green")
    d.centered_state(1230, 365, 320, 116, "failed", "失败", "red")
    d.centered_state(1230, 525, 320, 116, "cancelled", "已取消", "slate")
    d.centered_state(635, 625, 300, 128, "unknown", "待确认 · 非终态", "yellow", cn_size=25)

    # 起始
    d.dot(92, 340, 17, INK)
    d.arrow([(112, 340), (176, 340)], color=INK, width=4.5, head=15)
    d.label(137, 300, "提交成功", size=22, fg=MUTED, bg=BG)

    # queued ↔ running
    d.arrow([(452, 326), (646, 326)], color=LINE, width=5, head=17)
    d.label(548, 291, "开始执行 / 心跳", size=24, fg="#234A9A", bg=BG)
    d.arrow(
        cubic((706, 405), (672, 474), (488, 474), (430, 407)),
        color="#C27A0A", width=4, dashed=True, head=15,
    )
    d.label(568, 448, "队列快照仍 pending", size=23, fg="#8A5600", bg=BG)

    # running → 终态
    d.arrow([(922, 300), (1226, 265)], color="#148A52", width=5, head=17)
    d.label(1020, 251, "产物落盘", size=24, fg="#0F6B40", bg=BG)
    d.arrow([(922, 340), (1226, 420)], color="#C0352B", width=5, head=17)
    d.label(1025, 365, "致命错误", size=24, fg="#9D2A22", bg=BG)
    d.arrow([(922, 376), (1226, 566)], color="#64748B", width=5, head=17)
    d.label(1022, 492, "中断 / 取消", size=24, fg="#334155", bg=BG)

    # running ↔ unknown
    d.arrow([(836, 407), (836, 622)], color="#C27A0A", width=4, dashed=True, head=15)
    d.label(995, 548, "超时 / 重启恢复", size=24, fg="#8A5600", bg=BG)
    d.arrow([(712, 622), (712, 410)], color="#148A52", width=4, dashed=True, head=15)
    d.label(566, 548, "续查：仍在运行", size=24, fg="#0F6B40", bg=BG)

    # queued → unknown
    d.arrow([(236, 407), (236, 688), (632, 688)], color="#C27A0A", width=4, dashed=True, head=15)
    d.label(410, 665, "重启 / 超时", size=24, fg="#8A5600", bg=BG)

    # unknown 后续续查
    d.arrow([(938, 688), (970, 688)], color="#148A52", width=4.5, head=15)
    d.panel(974, 654, 520, 84, "#EAF8F0", "#148A52", radius=18, width=2)
    d._text(994, 666, "后续续查 comfyui_run(promptId)", 24, "#0F6B40", bold=True)
    d._text(994, 700, "可转回 running / done / failed / cancelled", 22, "#0F6B40")

    # 读图卡片
    d.box(
        52, 805, 548, 240, "终态保护（Core RunRegistry）", [
            "• done / failed / cancelled 写入后",
            "  不会被迟到的队列/进度心跳改回活跃态",
            "• unknown 不在此集合，可续查",
            "  转回 running / done / failed / cancelled",
        ], "green", title_size=28, body_size=24, item_gap=3,
    )
    d.box(
        626, 805, 548, 240, "初始登记（Atelier DB）", [
            "• 仅新提交登记，续查跳过",
            "• 优先读 Core 状态，否则 queued",
            "• onConflictDoNothing 不覆写终态",
            "• 重复 promptId 保留已有行与产物",
        ], "green", title_size=27, body_size=22, item_gap=1,
    )
    d.box(
        1200, 805, 548, 240, "单调迁移与重启收敛", [
            "• canApplyRunState 禁止状态回退",
            "• 启动对账：活跃缺失/stale → unknown",
            "• 卡片对 unknown 停轮询，可重新核对",
            "• POST /recheck 恢复 running / done",
        ], "green", title_size=27, body_size=22, item_gap=1,
    )
    return d


def figure_state_sync_gaps() -> Diagram:
    d = Diagram(
        1800,
        1210,
        part="调度图 04 / 04 · 状态同步",
        title="三份状态视图与同步收敛",
        subtitle="Core 内存为运行时源、RunSyncService 后台单调投影到 Atelier DB、RunCard 只读轮询并有限收敛",
    )

    # 上排：写入来源、数据库、前端视图
    d.box(
        52, 200, 450, 210, "AgentLoop · 结果登记", [
            "• 仅新提交工具进入登记",
            "• onConflictDoNothing 护终态",
            "• 优先 Core state，否则 queued",
            "• emit run_registered",
        ], "violet", title_size=28, body_size=22, item_gap=1,
    )
    d.box(
        650, 200, 480, 210, "Atelier DB · generation_runs", [
            "• 启动对账：活跃缺失/stale → unknown",
            "• 订阅 Core 事件实时单调投影写回",
            "• 批量出图逐条落库 effectiveVars",
            "• 删除会话受回合锁保护（活跃返 409）",
        ], "slate", title_size=30, body_size=23, item_gap=2,
    )
    d.box(
        1310, 200, 438, 480, "RunCard · 状态视图与轮询", [
            "• 初始：DB 行 / SSE 注册事件",
            "• 每 1.5s GET /api/runs/:id/status",
            "• done/failed/cancelled/unknown 停轮询",
            "• unknown 显示「重新核对」调 /recheck",
            "• 404 立即停止，不无限重试",
            "• 瞬态异常指数退避（2/4/8/15s 后停）",
            "• 初始 failed/cancelled/unknown 不轮询",
        ], "blue", title_size=30, body_size=23, item_gap=5,
    )

    # 下排：Core 内存、查询服务
    d.box(
        52, 470, 430, 200, "Core · 内存 RunRegistry", [
            "• watcher 更新队列 / 进度 / 状态",
            "• runs.json 节流落盘",
            "• 重启：活跃 → unknown + stale",
            "• 预览帧只在内存，重启丢失",
        ], "orange", title_size=30, body_size=24, item_gap=0,
    )
    d.box(
        650, 470, 480, 200, "Workbench + RunSyncService", [
            "• getRunStatus 严格只读不写 DB",
            "• subscribe() 实时投影 + 30s 兜底",
            "• cancel / rerun / recheck 全闭环",
            "• 续查直调 Core upsert 补建收敛",
        ], "teal", title_size=26, body_size=21, item_gap=0,
    )

    # 箭头
    d.arrow([(503, 305), (648, 305)], color=LINE, width=4.5, head=15)
    d.label(575, 305, "单调登记", size=23, fg="#5030B5", bg=BG)
    d.arrow([(1131, 305), (1308, 305)], color=LINE, width=4.5, head=15)
    d.label(1219, 305, "历史恢复", size=23, fg="#234A9A", bg=BG)
    d.arrow([(483, 570), (648, 570)], color="#C4490B", width=4.5, head=15)
    d.label(566, 570, "mem 优先", size=24, fg="#A33E08", bg=BG)
    d.arrow([(1131, 570), (1308, 570)], color="#0E8B83", width=4.5, head=15)
    d.label(1219, 570, "只读返回", size=23, fg="#0A665F", bg=BG)
    d.arrow([(930, 470), (930, 412)], color="#148A52", width=4.5, head=15)
    d.label(1030, 441, "事件驱动实时投影", size=23, fg="#0F6B40", bg=BG)

    # 已修复收敛保障：2×2 绿卡片
    d._text(52, 697, "已修复的状态收敛保障", 27, "#0F6B40", bold=True)
    gap_cards = [
        (
            "① unknown 与 404 不再无限轮询",
            [
                "• RUN_POLL_STOP_STATES 包含 unknown 与终态",
                "• 404 立刻终止；网络错误 2/4/8/15s 后停止并可手动重试",
                "• unknown 卡片提供「重新核对」触发 POST /recheck",
            ],
        ),
        (
            "② 事件驱动同步 + 启动对账",
            [
                "• 订阅 @cwb/core 0.11.3 RunRegistry.subscribe() 实时写库",
                "• 页面关闭期间 DB 照常推进，30s 低频兜底对账",
                "• 支持卡片取消（/cancel）与 0-Token 确定性重跑（/rerun）",
            ],
        ),
        (
            "③ 终态与续查严格单调",
            [
                "• comfyui_run({promptId}) 续查不进入新提交登记路径",
                "• onConflictDoNothing + canApplyRunState 禁止状态回退",
                "• unknown 恢复为 running 时自动清理旧 error 与 finishedAt",
            ],
        ),
        (
            "④ 明确保留的已知边界（M2+）",
            [
                "• 潜空间预览帧只在内存，服务重启后丢失属预期",
                "• 多实例分布式锁 / 常驻 SSE 推送不在 M1 范围",
                "• runs.json 被淘汰时由 POST /recheck 直接消费工具结果收敛",
            ],
        ),
    ]
    positions = [(52, 744), (916, 744), (52, 950), (916, 950)]
    for (title, items), (x, y) in zip(gap_cards, positions):
        d.box(x, y, 842, 188, title, items, "green", title_size=28, body_size=23, item_gap=2)
    return d


if __name__ == "__main__":
    figure_overview().save("01-scheduling-overview.png")
    figure_agent_turn().save("02-agent-turn-state.png")
    figure_generation_state().save("03-generation-run-state.png")
    figure_state_sync_gaps().save("04-state-sync-gaps.png")
