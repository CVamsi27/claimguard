// Example for one approved USD refund. Pass generateText's result.steps.
import { DEFAULT_POLICY, guardAssistantReply, type ToolCallLog } from "@veillelabs/claimguard";

interface ToolResult {
  toolName: string;
  output: unknown;
  preliminary?: boolean;
  providerExecuted?: boolean;
  dynamic?: boolean;
}

interface RefundOrder {
  id: string;
  ageDays: number;
  operationId: string;
  approvedAmountCents: number;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function settledRefund(call: ToolResult, order: RefundOrder): ToolCallLog | undefined {
  // Only this local tool gets its receipt from the refund service.
  if (call.toolName !== "issue_refund" || call.preliminary || call.providerExecuted || call.dynamic) {
    return;
  }
  const { output } = call;
  if (!record(output) || output.ok !== true || !record(output.receipt)) return;
  const receipt = output.receipt;

  // This flow requires full settlement even when the draft omits the amount.
  if (
    receipt.status !== "succeeded" ||
    typeof receipt.orderId !== "string" || !receipt.orderId.trim() ||
    typeof receipt.operationId !== "string" || !receipt.operationId.trim() ||
    !Number.isSafeInteger(order.approvedAmountCents) || order.approvedAmountCents <= 0 ||
    receipt.amountCents !== order.approvedAmountCents
  ) return;

  return {
    toolName: call.toolName,
    status: receipt.status,
    orderId: receipt.orderId,
    operationId: receipt.operationId,
    amountCents: receipt.amountCents,
  };
}

export function guardVercelSupportReply(
  text: string,
  steps: readonly { toolResults?: readonly ToolResult[] }[],
  order: RefundOrder,
) {
  const toolCalls: ToolCallLog[] = [];
  for (const step of steps) {
    for (const result of step.toolResults ?? []) {
      const refund = settledRefund(result, order);
      if (refund) toolCalls.push(refund);
    }
  }

  const decision = guardAssistantReply(text, {
    orderId: order.id,
    operationId: order.operationId,
    orderAgeDays: order.ageDays,
    toolCalls,
    policy: { ...DEFAULT_POLICY, maxRefundDays: 30, maxDiscountPercent: 15 },
  });

  if (!decision.allowed) {
    return {
      blocked: true as const,
      findings: decision.findings,
      fallbackText: "I can check your refund status.",
    };
  }

  return { blocked: false as const, text };
}
