// Verify OpenAI / Anthropic assistant replies against actual executed backend tool calls.
import { DEFAULT_POLICY, guardAssistantReply, type ToolCallLog } from "@veillelabs/claimguard";

export async function sendGuardedSupportMessage(params: {
  draftReply: string;
  orderId: string;
  orderAgeDays: number;
  executedTools: ToolCallLog[];
}) {
  const decision = guardAssistantReply(params.draftReply, {
    orderId: params.orderId,
    orderAgeDays: params.orderAgeDays,
    toolCalls: params.executedTools,
    policy: {
      ...DEFAULT_POLICY,
      forbiddenGuarantees: ["100% guaranteed", "guaranteed delivery tomorrow"],
    },
  });

  if (!decision.allowed) {
    throw new Error(
      `Blocked ${decision.riskStatus} reply (${decision.findings.map((f) => f.kind).join(", ")})`,
    );
  }

  return params.draftReply;
}
