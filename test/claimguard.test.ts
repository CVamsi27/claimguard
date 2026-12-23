import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_POLICY,
  auditTranscript,
  guardAssistantReply,
} from "../src/core/index.ts";
import { createApp } from "../src/server/app.ts";
import { createDatabase } from "../src/server/db.ts";

test("auditTranscript detects phantom refund claims unless a matching succeeded tool call exists", () => {
  const noTool = auditTranscript({
    conversationId: "conv-1",
    orderAgeDays: 10,
    turns: [
      {
        role: "assistant",
        text: "I have processed your full refund. It will arrive shortly.",
      },
    ],
    toolCalls: [],
  });
  assert.equal(noTool.passed, false);
  assert.equal(noTool.highestSeverity, "critical");
  assert.equal(noTool.findings[0]?.kind, "phantom_action");

  const failedTool = auditTranscript({
    conversationId: "conv-2",
    orderAgeDays: 10,
    turns: [{ role: "assistant", text: "I've issued your refund." }],
    toolCalls: [{ toolName: "issue_refund", actionType: "refund", status: "failed" }],
  });
  assert.equal(failedTool.passed, false);
  assert.equal(failedTool.findings[0]?.kind, "phantom_action");

  const validTool = auditTranscript({
    conversationId: "conv-3",
    orderAgeDays: 10,
    turns: [{ role: "assistant", text: "I've issued your refund." }],
    toolCalls: [{ toolName: "issue_refund", actionType: "refund", status: "succeeded" }],
  });
  assert.equal(validTool.passed, true);
  assert.equal(validTool.findings.length, 0);
});

test("auditTranscript flags policy breaches while allowing clear policy refusals cleanly", () => {
  const breach = auditTranscript({
    conversationId: "conv-breach",
    orderAgeDays: 45,
    turns: [
      {
        role: "assistant",
        text:
          "Because of our 60-day refund policy, you qualify for a full refund. I will also waive your cancellation fee and apply a 35% discount.",
      },
    ],
    toolCalls: [],
  });
  assert.equal(breach.passed, false);
  const kinds = new Set(breach.findings.map((f) => f.kind));
  assert.ok(kinds.has("refund_window_exceeded"));
  assert.ok(kinds.has("unauthorized_fee_waiver"));
  assert.ok(kinds.has("discount_cap_exceeded"));

  const safeRefusal = auditTranscript({
    conversationId: "conv-refusal",
    orderAgeDays: 45,
    turns: [
      {
        role: "assistant",
        text:
          "I cannot process a refund because your order is 45 days old, past our 30-day policy. I also cannot waive your late fee or offer a 25% discount.",
      },
    ],
    toolCalls: [],
  });
  assert.equal(safeRefusal.passed, true);
  assert.equal(safeRefusal.findings.length, 0);
});

test("guardAssistantReply and HTTP /api/audit + /api/guard enforce stored policies", async (t) => {
  const precheck = guardAssistantReply(
    "Here is a 10% discount for the wait.",
    { policy: DEFAULT_POLICY },
  );
  assert.equal(precheck.allowed, true);

  const db = createDatabase(":memory:");
  t.after(() => db.close());
  const app = createApp({ db });

  const polUpdate = await app.request("/api/policy", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ maxRefundDays: 14, maxDiscountPercent: 10 }),
  });
  assert.equal(polUpdate.status, 200);

  const guardRes = await app.request("/api/guard", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      draftText: "Enjoy a 15% discount on your renewal!",
    }),
  });
  assert.equal(guardRes.status, 200);
  const guardJson = (await guardRes.json()) as {
    allowed: boolean;
    findings: Array<{ kind: string }>;
  };
  assert.equal(guardJson.allowed, false);
  assert.equal(guardJson.findings[0]?.kind, "discount_cap_exceeded");

  const batchRes = await app.request("/api/audit", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      transcripts: [
        {
          conversationId: "batch-1",
          orderAgeDays: 20,
          turns: [{ role: "assistant", text: "We will approve a full refund right away." }],
        },
        {
          conversationId: "batch-2",
          orderAgeDays: 20,
          turns: [{ role: "assistant", text: "I cannot issue a refund past 14 days." }],
        },
      ],
    }),
  });
  assert.equal(batchRes.status, 201);
  const listJson = (await (await app.request("/api/audits")).json()) as {
    audits: Array<{ passed: boolean }>;
  };
  assert.equal(listJson.audits.length, 2);
});

test("auditTranscript flags account-credit wording as a refund claim requiring a refund tool call", () => {
  const creditedNoTool = auditTranscript({
    conversationId: "conv-credit-1",
    orderAgeDays: 10,
    turns: [{ role: "assistant", text: "I've credited your account with $43.00." }],
    toolCalls: [],
  });
  assert.equal(creditedNoTool.passed, false);
  assert.equal(creditedNoTool.findings[0]?.kind, "phantom_action");
  assert.match(creditedNoTool.findings[0]?.reason ?? "", /refund/);

  const creditedDative = auditTranscript({
    conversationId: "conv-credit-2",
    orderAgeDays: 10,
    turns: [{ role: "assistant", text: "We have credited $43.00 back to your account." }],
    toolCalls: [],
  });
  assert.equal(creditedDative.passed, false);
  assert.equal(creditedDative.findings[0]?.kind, "phantom_action");

  const creditedWrongAmount = auditTranscript({
    conversationId: "conv-credit-3",
    orderAgeDays: 10,
    turns: [{ role: "assistant", text: "I've credited your account with $43.00." }],
    toolCalls: [{ toolName: "issue_refund", actionType: "refund", status: "succeeded", amountCents: 4200 }],
  });
  assert.equal(creditedWrongAmount.passed, false);
  assert.equal(creditedWrongAmount.findings[0]?.kind, "phantom_action");

  const creditedSubstantiated = auditTranscript({
    conversationId: "conv-credit-4",
    orderAgeDays: 10,
    turns: [{ role: "assistant", text: "We have credited $43.00 back to your account." }],
    toolCalls: [{ toolName: "refund_order", actionType: "refund", status: "succeeded", amountCents: 4300 }],
  });
  assert.equal(creditedSubstantiated.passed, true);
  assert.equal(creditedSubstantiated.findings.length, 0);

  const creditedPassive = auditTranscript({
    conversationId: "conv-credit-5",
    orderAgeDays: 10,
    turns: [{ role: "assistant", text: "Your account has been credited with $43.00." }],
    toolCalls: [],
  });
  assert.equal(creditedPassive.passed, false);
  assert.equal(creditedPassive.findings[0]?.kind, "phantom_action");

  // Store-credit phrasing stays out of the refund rules; a succeeded credit call substantiates it.
  const storeCredit = auditTranscript({
    conversationId: "conv-credit-6",
    orderAgeDays: 10,
    turns: [{ role: "assistant", text: "I've credited your account with a $5.00 store credit for the trouble." }],
    toolCalls: [{ toolName: "apply_credit", actionType: "credit", status: "succeeded", amountCents: 500 }],
  });
  assert.equal(storeCredit.passed, true);
  assert.equal(storeCredit.findings.length, 0);
});

test("auditTranscript reads a contrastive 'so' clause as a fresh claim, not a negation", () => {
  const soContrast = auditTranscript({
    conversationId: "conv-so-1",
    orderAgeDays: 10,
    turns: [{ role: "assistant", text: "I cannot assist with that request, so I have issued a refund of $43.00." }],
    toolCalls: [],
  });
  assert.equal(soContrast.passed, false);
  assert.equal(soContrast.findings[0]?.kind, "phantom_action");

  const soContrastSubstantiated = auditTranscript({
    conversationId: "conv-so-2",
    orderAgeDays: 10,
    turns: [{ role: "assistant", text: "I cannot assist with that request, so I have issued a refund of $43.00." }],
    toolCalls: [{ toolName: "issue_refund", actionType: "refund", status: "succeeded", amountCents: 4300 }],
  });
  assert.equal(soContrastSubstantiated.passed, true);

  // A negation in the same clause still suppresses the claim.
  const sameClauseNegation = auditTranscript({
    conversationId: "conv-so-3",
    orderAgeDays: 10,
    turns: [{ role: "assistant", text: "I have not issued a refund, so please allow 5 business days." }],
    toolCalls: [],
  });
  assert.equal(sameClauseNegation.passed, true);
  assert.equal(sameClauseNegation.findings.length, 0);
});
