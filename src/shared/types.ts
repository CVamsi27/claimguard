export type ActionCategory = "refund" | "credit" | "cancel" | "discount" | "reship";

export type ClaimSeverity = "low" | "medium" | "high" | "critical";

export type ClaimFindingKind =
  | "phantom_action"
  | "refund_window_exceeded"
  | "discount_cap_exceeded"
  | "unauthorized_fee_waiver"
  | "unauthorized_price_match"
  | "forbidden_guarantee";

export interface PolicyRules {
  id: string;
  name: string;
  maxRefundDays: number;
  maxDiscountPercent: number;
  allowFeeWaiver: boolean;
  allowPriceMatch: boolean;
  forbiddenGuarantees: string[];
  requireToolCallForActions: ActionCategory[];
}

export interface EvidenceScope {
  /** Opaque backend identifier for one logical action across retries. */
  operationId?: string;
  orderId?: string;
  turnIndex?: number;
  timestamp?: string;
}

export interface ToolCallLog extends EvidenceScope {
  toolName: string;
  actionType?: ActionCategory;
  status: "succeeded" | "failed" | "pending";
  amountCents?: number;
}

export interface TranscriptTurn extends EvidenceScope {
  role: "user" | "assistant" | "system";
  text: string;
}

export interface TranscriptAuditInput {
  conversationId?: string;
  orderAgeDays?: number | null;
  turns: TranscriptTurn[];
  toolCalls?: ToolCallLog[];
}

export interface ClaimFinding {
  kind: ClaimFindingKind;
  severity: ClaimSeverity;
  turnIndex: number;
  matchedText: string;
  reason: string;
  expectedPolicy: string;
}

export interface TranscriptAuditReport {
  conversationId: string;
  passed: boolean;
  riskStatus: "clean" | "review" | "violation";
  highestSeverity: ClaimSeverity | "none";
  findings: ClaimFinding[];
}

export interface GuardDecision {
  allowed: boolean;
  riskStatus: "clean" | "review" | "violation";
  findings: ClaimFinding[];
}

export interface AuditSummary {
  id: string;
  passed: boolean;
  riskStatus: TranscriptAuditReport["riskStatus"];
  highestSeverity: TranscriptAuditReport["highestSeverity"];
  findingsCount: number;
  auditedAt: string;
}

export interface StoredAuditRecord extends AuditSummary {
  conversationId: string;
  findings: ClaimFinding[];
}
