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
