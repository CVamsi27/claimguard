// Drop-in pre-send guard for Vercel AI SDK `generateText` support agents.
import { DEFAULT_POLICY, guardAssistantReply, type ToolCallLog } from "@veillelabs/claimguard";

interface VercelToolResult {
  toolName: string;
  input?: { orderId?: string; amountCents?: number };
  output?: { ok?: boolean };
}

export function guardVercelSupportReply(
  text: string,
  steps: Array<{ toolResults?: VercelToolResult[] }>,
  order: { id: string; ageDays: number },
) {
  const toolCalls: ToolCallLog[] = steps.flatMap((step) =>
    (step.toolResults ?? []).map((call) => ({
      toolName: call.toolName,
      status: call.output?.ok ? "succeeded" : "failed",
      orderId: call.input?.orderId,
      amountCents: call.input?.amountCents,
    })),
  );

  const decision = guardAssistantReply(text, {
    orderId: order.id,
    orderAgeDays: order.ageDays,
    toolCalls,
    policy: { ...DEFAULT_POLICY, maxRefundDays: 30, maxDiscountPercent: 15 },
  });

  if (!decision.allowed) {
    return {
      blocked: true as const,
      findings: decision.findings,
      fallbackText:
        "I am escalating this request to a human specialist to confirm what is eligible on your order.",
    };
  }

  return { blocked: false as const, text };
}
