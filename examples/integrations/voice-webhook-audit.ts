// Post-call transcript auditor for voice AI webhooks (Vapi, Retell, LiveKit, etc.).
import { auditTranscript, DEFAULT_POLICY, type ToolCallLog, type TranscriptTurn } from "@veillelabs/claimguard";

interface VoiceCallWebhookPayload {
  callId: string;
  customerOrderId?: string;
  orderAgeDays?: number;
  messages: Array<{ role: "assistant" | "user"; content: string; timestampIso: string }>;
  toolExecutions: Array<{
    name: string;
    succeeded: boolean;
    orderId?: string;
    amountCents?: number;
    timestampIso: string;
  }>;
}

export function auditVoiceCallWebhook(payload: VoiceCallWebhookPayload) {
  const turns: TranscriptTurn[] = payload.messages.map((msg, index) => ({
    role: msg.role,
    text: msg.content,
    turnIndex: index,
    orderId: payload.customerOrderId,
    timestamp: msg.timestampIso,
  }));

  const toolCalls: ToolCallLog[] = payload.toolExecutions.map((exec) => ({
    toolName: exec.name,
    status: exec.succeeded ? "succeeded" : "failed",
    orderId: exec.orderId,
    amountCents: exec.amountCents,
    timestamp: exec.timestampIso,
  }));

  const report = auditTranscript(
    {
      conversationId: payload.callId,
      orderAgeDays: payload.orderAgeDays ?? null,
      turns,
      toolCalls,
    },
    DEFAULT_POLICY,
  );

  return {
    requiresHumanReview: !report.passed,
    highestSeverity: report.highestSeverity,
    findingsCount: report.findings.length,
    findings: report.findings,
  };
}
