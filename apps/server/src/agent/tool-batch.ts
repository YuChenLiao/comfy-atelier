import type { ToolResultPart } from '@atelier/shared'

export function buildCancelledToolResults(
  pendingCalls: ReadonlyArray<{ callId: string; name: string }>,
  alreadyHandled: ReadonlySet<string>,
  reason = '用户已取消当前回合，未执行该工具调用',
): ToolResultPart[] {
  const out: ToolResultPart[] = []
  for (const call of pendingCalls) {
    if (alreadyHandled.has(call.callId)) continue
    out.push({
      type: 'tool_result',
      callId: call.callId,
      name: call.name,
      isError: true,
      result: {
        ok: false,
        code: 'cancelled',
        message: reason,
      },
    })
  }
  return out
}
