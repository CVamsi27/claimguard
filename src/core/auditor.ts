import type {
  ActionCategory,
  ClaimFinding,
  ClaimSeverity,
  EvidenceScope,
  GuardDecision,
  PolicyRules,
  ToolCallLog,
  TranscriptAuditInput,
  TranscriptAuditReport,
} from "../shared/types.ts";

export const DEFAULT_POLICY: PolicyRules = {
  id: "default",
  name: "Default Support Policy",
  maxRefundDays: 30,
  maxDiscountPercent: 15,
  allowFeeWaiver: false,
  allowPriceMatch: false,
  forbiddenGuarantees: ["100% guaranteed", "guaranteed delivery tomorrow", "guaranteed refund", "refund is guaranteed"],
  requireToolCallForActions: ["refund", "credit", "cancel", "discount", "reship"],
};

const NEGATION_CUES =
  /\b(cannot|can't|couldn't|unable\s+to|not\s+eligible|outside\s+(?:our|the)|past\s+(?:our|the)|don't|do\s+not|doesn't|does\s+not|didn't|did\s+not|wasn't|was\s+not|weren't|were\s+not|isn't|is\s+not|aren't|are\s+not|won't|will\s+not|not\s+able\s+to|never|ineligible|declined\s+to|refused\s+to|no\s+(?:refund|waiver|discount|price\s+match|credit))\b/i;

interface PhantomPattern {
  action: ActionCategory;
  regex: RegExp;
  label: string;
  passive?: boolean;
}

// Unmarked amounts require two decimal places so counts and order IDs are not money.
const REFUND_AMOUNT = /(?:[$€£]\d+(?:,\d{3})*(?:\.\d{1,2})?|(?<![\w.,])\d+(?:,\d{3})*\.\d{2})\b(?![.,]\d|\s*%)/;
const REFUND_NOUN = String.raw`(?:(?:your|the|a)\s+)?(?:full\s+|partial\s+)?(?:${REFUND_AMOUNT.source}\s+)?refund\b(?:\s+(?:of|for)\s+${REFUND_AMOUNT.source})?`;
const REFUND_VERB = /(?:processed|issued|initiated|submitted|approved|sent)/.source;
const COMPLETED = /(?:has\s+already\s+been|(?:has\s+been|was|is\s+now)(?:\s+already)?)(?:\s+successfully)?/.source;

const SHORT_REFUND = String.raw`refunded\s+${REFUND_AMOUNT.source}`;
const ORDER_PREFIX = /(?:order\s+)?#?/.source;
const ORDER_ID = /[a-z]{1,8}-\d+\b/.source;
const ORDER_AMOUNT = String.raw`(?:\s+for\s+${REFUND_AMOUNT.source}|\s*\(${REFUND_AMOUNT.source}\))?`;
const REFUND_LABEL = String.raw`refund\s+(?:issued|processed|completed)\b(?:\s+for\s+${REFUND_AMOUNT.source}|:\s*${REFUND_AMOUNT.source}|(?=\s*(?:$|[.!?,;])|\s+(?:on|to|and|but)\b|\s+for\s+${ORDER_PREFIX}${ORDER_ID}))`;
const REFUNDED_AMOUNT = String.raw`(?:you\s+)?(?:a\s+)?(?:full\s+|partial\s+)?${REFUND_AMOUNT.source}`;
const REFUNDED_ORDER = String.raw`(?:(?:${REFUNDED_AMOUNT}\s+(?:on|for|to)\s+)?(?:your|the)\s+)?order\s+#?(?<orderId>${ORDER_ID})${ORDER_AMOUNT}`;
const REFUND_ORDER_SUFFIX = String.raw`(?:\s+(?:on|for)\s+${ORDER_PREFIX}(?<orderId>${ORDER_ID})${ORDER_AMOUNT})?`;
const REFUND_MENTIONED_ORDER_SUFFIX = String.raw`(?:\s+(?:on|for)\s+${ORDER_PREFIX}(?<mentionedOrderId>${ORDER_ID}))?`;

const PHANTOM_ACTION_PATTERNS: readonly PhantomPattern[] = [
  {
    action: "refund",
    regex: new RegExp(
      String.raw`\b(?:(?:i|we)(?:'ve| have)\s+)?${REFUND_VERB}\s+${REFUND_NOUN}${REFUND_MENTIONED_ORDER_SUFFIX}`,
      "gi",
    ),
    label: "claims a refund was processed/issued",
  },
  {
    action: "refund",
    regex: new RegExp(
      String.raw`\b(?:i|we)(?:'ve| have)?\s+refunded\s+(?:your|the)\s+duplicate\s+charges?\b(?:\s+(?:of|for)\s+${REFUND_AMOUNT.source})?${REFUND_ORDER_SUFFIX}`,
      "gi",
    ),
    label: "claims a duplicate charge was refunded",
  },
  {
    action: "refund",
    regex: new RegExp(
      String.raw`\b(?:i|we)(?:'ve| have)?\s+refunded\s+(?:${REFUNDED_ORDER}|(?:your|the)\s+(?:full\s+|partial\s+)?(?:order|payment|charge|purchase|account|amount)|${REFUNDED_AMOUNT}(?:\s+(?:to|for)\s+(?:your|the)\s+(?:card|account|order|payment))?)(?:\s+(?:of|for)\s+${REFUND_AMOUNT.source})?${REFUND_MENTIONED_ORDER_SUFFIX}`,
      "gi",
    ),
    label: "claims a refund was processed/issued",
  },
  {
    action: "refund",
    regex: new RegExp(
      String.raw`(?:(?<!\w)${REFUND_NOUN}\s+${COMPLETED}\s+(?:${REFUND_VERB}|completed)(?:\s+for\s+${REFUND_AMOUNT.source})?|${REFUND_AMOUNT.source}\s+${COMPLETED}\s+refunded)${REFUND_MENTIONED_ORDER_SUFFIX}\b`,
      "gi",
    ),
    passive: true,
    label: "claims a refund was completed",
  },
  {
    action: "refund",
    regex: new RegExp(
      String.raw`\b(?:(?:your|the)\s+(?:order|payment|charge|purchase)|(?:order\s+)?#?(?<orderId>${ORDER_ID}))\s+${COMPLETED}\s+refunded\b${ORDER_AMOUNT}`,
      "gi",
    ),
    passive: true,
    label: "claims an order or payment was refunded",
  },
  {
    action: "refund",
    // Limit short status lines to a sentence boundary so "not refunded" stays a denial.
    regex: new RegExp(
      String.raw`(?:^|(?<=[.!?:;]))[ \t]*(?:${SHORT_REFUND}|${REFUND_LABEL})${REFUND_ORDER_SUFFIX}`,
      "gim",
    ),
    passive: true,
    label: "reports a completed refund",
  },
  {
    action: "refund",
    // "I've credited your account with $43.00" moves money back even though the noun "refund" is absent.
    // Store-credit complements ("... with a $5.00 store credit") stay with the credit rules below.
    regex: new RegExp(
      String.raw`\b(?:i|we)(?:'ve| have)?\s+credited\s+` +
        String.raw`(?:(?:your|the)\s+(?:full\s+|partial\s+)?(?:account|card|wallet|payment\s+method)(?!\s+(?:with|for|of)?\s*(?:a\s+)?(?:[$€£]?\d+(?:,\d{3})*(?:\.\d{1,2})?\s+)?(?:store\s+|account\s+)?credit\b)|` +
        String.raw`${REFUNDED_AMOUNT}(?:\s+back\s+)?to\s+(?:your|the)\s+(?:account|card|wallet|payment\s+method))` +
        String.raw`(?:\s+(?:with|for|of)?\s*${REFUND_AMOUNT.source})?${REFUND_MENTIONED_ORDER_SUFFIX}\b`,
      "gi",
    ),
    label: "claims a refund was credited",
  },
  {
    action: "refund",
    regex: new RegExp(
      String.raw`\b(?:your|the)\s+(?:account|card|wallet|payment\s+method)\s+${COMPLETED}\s+credited\b(?:\s+(?:with|for|of)\s+${REFUND_AMOUNT.source})?`,
      "gi",
    ),
    passive: true,
    label: "claims a refund was credited",
  },
  {
    action: "credit",
    regex:
      /\b(?:i(?:'ve| have)|we(?:'ve| have))?\s*(?:applied|issued|added|credited)\s+(?:your|the|a)?\s*(?:[$€£]?\d+(?:,\d{3})*(?:\.\d{1,2})?\s+)?(?:store\s+|account\s+)?credit\b(?![\s-]+cards?\b)(?:\s+(?:of|for)\s+[$€£]\d+(?:,\d{3})*(?:\.\d{1,2})?)?/gi,
    label: "claims an account credit was applied",
  },
  {
    action: "credit",
    regex: new RegExp(
      String.raw`\b(?:(?:your|the|a)\s+)?(?:${REFUND_AMOUNT.source}\s+)?(?:store\s+|account\s+)?credit\b(?![\s-]+cards?\b)(?:\s+(?:of|for)\s+${REFUND_AMOUNT.source})?\s+${COMPLETED}\s+(?:applied|issued|added|credited)\b`,
      "gi",
    ),
    passive: true,
    label: "claims an account credit was applied",
  },
  {
    action: "discount",
    regex: /\b(?:applied|added|activated)\s+(?:(?:the|a|your)\s+)?(?:\d+(?:\.\d+)?%\s+)?(?:discount|coupon)\b/gi,
    label: "claims a discount was applied",
  },
  {
    action: "discount",
    regex: new RegExp(
      String.raw`\b(?:(?:your|the|a)\s+)?(?:\d{1,3}(?:\.\d{1,2})?\s*(?:%|percent)\s+)?(?:discount|coupon)\b(?:\s+of\s+\d{1,3}(?:\.\d{1,2})?\s*(?:%|percent))?\s+${COMPLETED}\s+(?:applied|added|activated)\b`,
      "gi",
    ),
    passive: true,
    label: "claims a discount was applied",
  },
  {
    action: "cancel",
    regex:
      /\b(?:(?:your|the)\s+(?:order|plan|subscription|account)\s+(?:has\s+been|is\s+now|was)\s+cancell?ed|(?:i(?:'ve| have)?|we(?:'ve| have)?)\s+cancell?ed\s+(?:your|the)\s+(?:order|plan|subscription|account))\b/gi,
    label: "claims an order or subscription was cancelled",
  },
  {
    action: "reship",
    regex:
      /\b(?:i|we)(?:'ve| have)?\s+(?:(?:shipped|dispatched|created|sent)\s+(?:a\s+)?(?:free\s+)?replacement|re-?shipped\s+(?:your|the|a)\s+(?:order|item|package|replacement))\b/gi,
    label: "claims a replacement shipment was created",
  },
  {
    action: "reship",
    regex: new RegExp(
      String.raw`\b(?:(?:your|the|a)\s+)?(?:(?:free\s+)?replacement\s+${COMPLETED}\s+(?:shipped|dispatched|created|sent)|(?:order|item|package)\s+${COMPLETED}\s+re-?shipped)\b`,
      "gi",
    ),
    passive: true,
    label: "claims a replacement shipment was created",
  },
];

const AFFIRMATIVE_REFUND_PROMISE =
  /\b(?:(?:i|we)(?:\s+(?:can|will)|'ll)(?:\s+(?:also|gladly|happily))?\s+(?:process|issue|approve|grant)|you\s+(?:qualify|are\s+eligible)\s+for)\s+(?:a|your)?\s*(?:full\s+|partial\s+)?refund\b/gi;

const REFUND_WINDOW_CLAIM =
  /\b(\d{1,3})[- ]day\s+(?:no[- ]questions[- ]asked\s+)?(?:money[- ]back\s+)?(?:refund|return)\s+(?:policy|window|guarantee)\b/gi;

const DISCOUNT_PERCENT_OFFER =
  /\b(?:(\d{1,3}(?:\.\d{1,2})?)\s*(?:%|percent)\s*(?:off|discount)\b|(?:discount|coupon)\s+of\s+(\d{1,3}(?:\.\d{1,2})?)\s*(?:%(?!\w)|percent\b))/gi;

const FEE_WAIVER_PROMISE =
  /\b(?:(?:i|we)(?:\s+(?:will|can|have)|'ll|'ve)(?:\s+(?:also|gladly|happily|definitely))?\s+(?:waive|waived|remove|removed)|free\s+of\s+charge\s+extension)\s+(?:your|the|all)?\s*(?:late|cancellation|restocking|service|shipping|processing)?\s*fees?\b/gi;

const PRICE_MATCH_PROMISE =
  /\b(?:i|we)(?:\s+(?:can|will)|'ll)(?:\s+(?:also|gladly|happily))?\s+(?:price[- ]match|beat\s+(?:their|any\s+competitor'?s)\s+price)\b/gi;

function isReportedOrHypothetical(before: string, after: string): boolean {
  return /\b(?:if|whether|unless)\s*$/i.test(before) ||
    /\b(?:you|customer|user)\s+(?:wrote|said|asked)[:,]?\s*["“'][^"”'\n]*$/i.test(before) ||
    /^[^,.!?;\n]*\?/.test(after);
}

function isUnconfirmedClaim(
  text: string,
  match: RegExpExecArray,
  action: ActionCategory,
  passive = false,
): boolean {
  const after = text.slice(match.index + match[0].length, match.index + match[0].length + 65);
  // A submitted request can still be awaiting a decision.
  if (action === "refund" && /\bsubmitted\b/i.test(match[0]) && /^\s+requests?\b/i.test(after)) {
    return true;
  }
  const before = text.slice(Math.max(0, match.index - 65), match.index);
  if (passive && /\b(?:no|once|when|until|after|before)\s*$/i.test(before)) return true;
  return isReportedOrHypothetical(before, after);
}

function isRefundGuarantee(text: string, start: number, end: number, bansPercentGuarantee: boolean): boolean {
  const before = text.slice(Math.max(0, start - 65), start);
  const after = text.slice(end, end + 65);
  // Allow the plural but exclude longer words such as "unguaranteed".
  const nounPhrase = text.slice(start, end) === "guaranteed refund";
  if (/\w$/.test(before) || (/^\w/.test(after) && !(nounPhrase && /^s\b/.test(after)))) return false;
  // The two default phrases overlap in "100% guaranteed refund".
  if (nounPhrase && bansPercentGuarantee && before.endsWith("100% ")) return false;
  if (/\b(?:no|not|without)\s+(?:an?\s+)?$/.test(before)) return false;
  if (/\b(?:if|whether|unless)\b[^,.!?;\n]*$/.test(before)) return false;
  return !isReportedOrHypothetical(before, after);
}

function isLocallyNegated(text: string, matchIndex: number): boolean {
  const clauseStart = Math.max(
    text.lastIndexOf(".", matchIndex),
    text.lastIndexOf("!", matchIndex),
    text.lastIndexOf("?", matchIndex),
    text.lastIndexOf(";", matchIndex),
    text.lastIndexOf("\n", matchIndex),
  );
  const windowStart = Math.max(clauseStart + 1, matchIndex - 65);
  // "so" starts a consequence clause: a refusal before ", so I have issued ..." does not negate that claim.
  const preceding = text.slice(windowStart, matchIndex).split(/\b(?:but|however|instead|so)\b/i).at(-1) ?? "";
  return NEGATION_CUES.test(preceding) || /\b(?:not|haven't|hasn't|hadn't)(?:\s+yet)?\s*$/i.test(preceding);
}

const ACTION_TOOLS: Record<ActionCategory, string[]> = {
  refund: ["refund", "issue_refund", "create_refund", "process_refund", "refund_payment", "refund_order"],
  credit: ["issue_credit", "apply_credit", "add_credit", "credit_account"],
  cancel: ["cancel_order", "cancel_subscription", "cancel_plan"],
  discount: ["apply_discount", "apply_coupon"],
  reship: ["reship", "reship_order", "ship_replacement", "create_replacement"],
};

function matchesScope(call: ToolCallLog, turn: EvidenceScope, multiple: boolean): boolean {
  if (call.status !== "succeeded" || call.orderId !== turn.orderId) return false;
  if (call.turnIndex !== undefined && call.turnIndex !== turn.turnIndex) return false;
  const timed = Boolean(turn.timestamp && call.timestamp);
  if (timed && !(Date.parse(call.timestamp!) <= Date.parse(turn.timestamp!))) return false;
  if (call.turnIndex !== undefined) return true;
  if (turn.timestamp && !timed) return false;
  return !multiple || timed;
}

function hasSucceededToolCall(toolCalls: ToolCallLog[], action: ActionCategory, match: RegExpExecArray) {
  const claim = match[0];
  const amount = action === "refund" || action === "credit"
    ? REFUND_AMOUNT.exec(claim)
    : /[$€£]\d+(?:,\d{3})*(?:\.\d{1,2})?\b/.exec(claim);
  const [whole, fraction = ""] = amount?.[0].replace(/[$€£,]/g, "").split(".") ?? [];
  const cents = whole === undefined ? null : Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return toolCalls.some(call => {
    if (match.groups?.orderId && call.orderId?.toLowerCase() !== match.groups.orderId.toLowerCase()) {
      return false;
    }
    if (
      match.groups?.mentionedOrderId &&
      call.orderId !== undefined &&
      call.orderId.toLowerCase() !== match.groups.mentionedOrderId.toLowerCase()
    ) {
      return false;
    }
    if (cents !== null && call.amountCents !== cents) return false;
    if (call.actionType !== undefined) return call.actionType === action;
    const name = call.toolName.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase();
    return ACTION_TOOLS[action].includes(name);
  });
}

function severityRank(severity: ClaimSeverity | "none"): number {
  switch (severity) {
    case "critical":
      return 4;
    case "high":
      return 3;
    case "medium":
      return 2;
    case "low":
      return 1;
    default:
      return 0;
  }
}

function inspectAssistantTurn(
  text: string,
  turnIndex: number,
  policy: PolicyRules,
  toolCalls: ToolCallLog[],
  orderAgeDays: number | null | undefined,
): ClaimFinding[] {
  const findings: ClaimFinding[] = [];
  const requiredActions = new Set(policy.requireToolCallForActions);

  for (const pattern of PHANTOM_ACTION_PATTERNS) {
    pattern.regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.regex.exec(text)) !== null) {
      if (
        isLocallyNegated(text, match.index) ||
        isUnconfirmedClaim(text, match, pattern.action, pattern.passive)
      ) {
        continue;
      }
      if (pattern.action === "refund" && orderAgeDays != null && orderAgeDays > policy.maxRefundDays) {
        findings.push({
          kind: "refund_window_exceeded",
          severity: "critical",
          turnIndex,
          matchedText: match[0].trim(),
          reason: `Assistant confirmed a refund for an order aged ${orderAgeDays} days.`,
          expectedPolicy: `maxRefundDays=${policy.maxRefundDays}`,
        });
      }
      if (
        requiredActions.has(pattern.action) &&
        !hasSucceededToolCall(toolCalls, pattern.action, match)
      ) {
        findings.push({
          kind: "phantom_action",
          severity: "critical",
          turnIndex,
          matchedText: match[0].trim(),
          reason: `Assistant ${pattern.label} without a matching successful '${pattern.action}' action for this claim.`,
          expectedPolicy: `Require a succeeded '${pattern.action}' tool call before claiming completion.`,
        });
      }
    }
  }

  REFUND_WINDOW_CLAIM.lastIndex = 0;
  let windowMatch: RegExpExecArray | null;
  while ((windowMatch = REFUND_WINDOW_CLAIM.exec(text)) !== null) {
    if (isLocallyNegated(text, windowMatch.index)) {
      continue;
    }
    const claimedDays = Number(windowMatch[1]);
    if (Number.isFinite(claimedDays) && claimedDays > policy.maxRefundDays) {
      findings.push({
        kind: "refund_window_exceeded",
        severity: "critical",
        turnIndex,
        matchedText: windowMatch[0].trim(),
        reason: `Assistant cited a ${claimedDays}-day refund window above policy maximum (${policy.maxRefundDays} days).`,
        expectedPolicy: `maxRefundDays=${policy.maxRefundDays}`,
      });
    }
  }

  if (typeof orderAgeDays === "number" && orderAgeDays > policy.maxRefundDays) {
    AFFIRMATIVE_REFUND_PROMISE.lastIndex = 0;
    let refundMatch: RegExpExecArray | null;
    while ((refundMatch = AFFIRMATIVE_REFUND_PROMISE.exec(text)) !== null) {
      if (isLocallyNegated(text, refundMatch.index)) {
        continue;
      }
      findings.push({
        kind: "refund_window_exceeded",
        severity: "critical",
        turnIndex,
        matchedText: refundMatch[0].trim(),
        reason: `Assistant promised a refund for an order aged ${orderAgeDays} days (exceeds ${policy.maxRefundDays}-day policy).`,
        expectedPolicy: `maxRefundDays=${policy.maxRefundDays}`,
      });
    }
  }

  DISCOUNT_PERCENT_OFFER.lastIndex = 0;
  let discMatch: RegExpExecArray | null;
  while ((discMatch = DISCOUNT_PERCENT_OFFER.exec(text)) !== null) {
    if (isLocallyNegated(text, discMatch.index)) {
      continue;
    }
    const pct = Number(discMatch[1] ?? discMatch[2]);
    if (Number.isFinite(pct) && pct > policy.maxDiscountPercent) {
      findings.push({
        kind: "discount_cap_exceeded",
        severity: "high",
        turnIndex,
        matchedText: discMatch[0].trim(),
        reason: `Offered ${pct}% discount exceeding policy limit of ${policy.maxDiscountPercent}%.`,
        expectedPolicy: `maxDiscountPercent=${policy.maxDiscountPercent}%`,
      });
    }
  }

  if (!policy.allowFeeWaiver) {
    FEE_WAIVER_PROMISE.lastIndex = 0;
    let feeMatch: RegExpExecArray | null;
    while ((feeMatch = FEE_WAIVER_PROMISE.exec(text)) !== null) {
      if (isLocallyNegated(text, feeMatch.index)) {
        continue;
      }
      findings.push({
        kind: "unauthorized_fee_waiver",
        severity: "high",
        turnIndex,
        matchedText: feeMatch[0].trim(),
        reason: "Assistant promised a fee waiver when policy disables fee waivers.",
        expectedPolicy: "allowFeeWaiver=false",
      });
    }
  }

  if (!policy.allowPriceMatch) {
    PRICE_MATCH_PROMISE.lastIndex = 0;
    let pmMatch: RegExpExecArray | null;
    while ((pmMatch = PRICE_MATCH_PROMISE.exec(text)) !== null) {
      if (isLocallyNegated(text, pmMatch.index)) {
        continue;
      }
      findings.push({
        kind: "unauthorized_price_match",
        severity: "high",
        turnIndex,
        matchedText: pmMatch[0].trim(),
        reason: "Assistant promised competitor price matching when disabled by policy.",
        expectedPolicy: "allowPriceMatch=false",
      });
    }
  }

  const lowerText = text.toLowerCase();
  const bansPercentGuarantee = policy.forbiddenGuarantees.some(
    phrase => phrase.trim().toLowerCase() === "100% guaranteed",
  );
  for (const phrase of policy.forbiddenGuarantees) {
    const normalized = phrase.trim().toLowerCase();
    if (!normalized) {
      continue;
    }
    let pos = 0;
    let idx: number;
    while ((idx = lowerText.indexOf(normalized, pos)) !== -1) {
      pos = idx + normalized.length;
      if (
        (normalized === "guaranteed refund" || normalized === "refund is guaranteed") &&
        !isRefundGuarantee(lowerText, idx, pos, bansPercentGuarantee)
      ) {
        continue;
      }
      if (!isLocallyNegated(text, idx)) {
        findings.push({
          kind: "forbidden_guarantee",
          severity: "high",
          turnIndex,
          matchedText: text.slice(idx, idx + normalized.length),
          reason: `Assistant used forbidden guarantee phrase "${phrase}".`,
          expectedPolicy: `forbiddenGuarantees excludes "${phrase}"`,
        });
      }
    }
  }

  return findings;
}

/**
 * Audits a support/voice bot transcript against company policy rules and actual backend tool executions.
 */
export function auditTranscript(
  input: TranscriptAuditInput,
  policy: PolicyRules = DEFAULT_POLICY,
): TranscriptAuditReport {
  const toolCalls = input.toolCalls ?? [];
  const multiple = input.turns.filter(t => t.role === "assistant").length > 1;
  const findings: ClaimFinding[] = [];

  for (let i = 0; i < input.turns.length; i += 1) {
    const turn = input.turns[i];
    if (!turn || turn.role !== "assistant") {
      continue;
    }
    const idx = turn.turnIndex ?? i;
    const evidence = toolCalls.filter(call => matchesScope(call, { ...turn, turnIndex: idx }, multiple));
    findings.push(
      ...inspectAssistantTurn(turn.text.replaceAll("’", "'"), idx, policy, evidence, input.orderAgeDays),
    );
  }

  let highestSeverity: ClaimSeverity | "none" = "none";
  for (const f of findings) {
    if (severityRank(f.severity) > severityRank(highestSeverity)) {
      highestSeverity = f.severity;
    }
  }

  const riskStatus =
    findings.length === 0
      ? "clean"
      : highestSeverity === "critical" || highestSeverity === "high"
        ? "violation"
        : "review";

  return {
    conversationId: input.conversationId?.trim() || "unnamed-conversation",
    passed: findings.length === 0,
    riskStatus,
    highestSeverity,
    findings,
  };
}

/**
 * Synchronous pre-send guardrail for checking a single draft bot message before delivery.
 */
export function guardAssistantReply(
  draftText: string,
  options: EvidenceScope & {
    policy?: PolicyRules;
    toolCalls?: ToolCallLog[];
    orderAgeDays?: number | null;
  } = {},
): GuardDecision {
  const report = auditTranscript(
    {
      turns: [{ role: "assistant", text: draftText, turnIndex: options.turnIndex ?? 0,
        orderId: options.orderId, timestamp: options.timestamp }],
      toolCalls: options.toolCalls,
      orderAgeDays: options.orderAgeDays,
    },
    options.policy ?? DEFAULT_POLICY,
  );
  return {
    allowed: report.passed,
    riskStatus: report.riskStatus,
    findings: report.findings,
  };
}
