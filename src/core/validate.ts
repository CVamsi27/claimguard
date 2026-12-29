import type { TranscriptAuditInput } from "../shared/types.ts";

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonnegative(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function validScope(row: Record<string, unknown>) {
  if (row.operationId !== undefined &&
      (typeof row.operationId !== "string" || !row.operationId.trim())) return false;
  if (row.orderId !== undefined && (typeof row.orderId !== "string" || !row.orderId.trim()))
    return false;
  if (row.turnIndex !== undefined && !nonnegative(row.turnIndex)) return false;
  if (row.timestamp === undefined) return true;
  if (
    typeof row.timestamp !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(row.timestamp) ||
    !Number.isFinite(Date.parse(row.timestamp))
  )
    return false;
  const date = row.timestamp.slice(0, 10);
  return new Date(date).toISOString().startsWith(date);
}

export function isTranscript(value: unknown): value is TranscriptAuditInput {
  if (!record(value) || !Array.isArray(value.turns) || !value.turns.length) return false;
  if (value.conversationId !== undefined && typeof value.conversationId !== "string") return false;
  if (value.orderAgeDays != null && !nonnegative(value.orderAgeDays)) return false;
  let previous = -1;
  for (const [index, turn] of value.turns.entries()) {
    if (
      !record(turn) ||
      !validScope(turn) ||
      typeof turn.text !== "string" ||
      typeof turn.role !== "string" ||
      !["assistant", "user", "system"].includes(turn.role)
    )
      return false;
    const position = Number(turn.turnIndex ?? index);
    if (position <= previous) return false;
    previous = position;
  }
  if (value.toolCalls === undefined) return true;
  return (
    Array.isArray(value.toolCalls) &&
    value.toolCalls.every(
      (call) =>
        record(call) &&
        validScope(call) &&
        typeof call.toolName === "string" &&
        !!call.toolName.trim() &&
        typeof call.status === "string" &&
        ["failed", "pending", "succeeded"].includes(call.status) &&
        (call.amountCents === undefined || nonnegative(call.amountCents)) &&
        (call.actionType === undefined ||
          (typeof call.actionType === "string" &&
            ["refund", "credit", "cancel", "discount", "reship"].includes(call.actionType))),
    )
  );
}
