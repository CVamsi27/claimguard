// Run next to vercel-ai-sdk.ts with Node 24+. All receipts are synthetic.
import assert from "node:assert/strict";
import test from "node:test";
import { guardVercelSupportReply } from "./vercel-ai-sdk.ts";

const order = { id: "A-17", ageDays: 2, operationId: "refund-2", approvedAmountCents: 4200 };
const receipt = { orderId: "A-17", operationId: "refund-2", amountCents: 4200, status: "succeeded" };
const claim = "Refund issued for $42.";
const result = {
  toolName: "issue_refund",
  input: { orderId: "A-17", amountCents: 4200 },
  output: { ok: true, receipt },
};

function review(text, ...results) {
  return guardVercelSupportReply(text, [{ toolResults: results }, { toolResults: [] }], order);
}

test("allow a matching receipt from an earlier step even without model arguments", () => {
  assert.deepEqual(review(claim, { ...result, input: undefined }), { blocked: false, text: claim });
});

for (const [reason, change] of [
  ["still pending", { status: "pending" }],
  ["failed", { status: "failed" }],
  ["for a different order", { orderId: "A-18" }],
  ["for the previous refund", { operationId: "refund-1" }],
  ["missing the operation ID", { operationId: undefined }],
  ["only $19", { amountCents: 1900 }],
]) {
  test("hold the $42 claim when the receipt is " + reason, () => {
    const output = { ok: true, receipt: { ...receipt, ...change } };
    const decision = review(claim, { ...result, output });
    assert.equal(decision.blocked, true);
    assert.ok(decision.findings.some((finding) => finding.kind === "phantom_action"));
  });
}

test("hold an amount-free confirmation when only part of the approved refund settled", () => {
  const output = { ok: true, receipt: { ...receipt, amountCents: 1900 } };
  assert.equal(review("Refund issued.", { ...result, output }).blocked, true);
});

test("a successful request without a receipt cannot confirm a refund", () => {
  assert.equal(review(claim, { ...result, output: { ok: true } }).blocked, true);
});

test("require a final result from the local refund tool", () => {
  for (const patch of [
    { preliminary: true },
    { providerExecuted: true },
    { dynamic: true },
    { toolName: "get_refund_status" },
    { output: { ok: false, receipt } },
    { output: { ok: "false", receipt } },
    { output: null },
  ]) {
    assert.equal(review(claim, { ...result, ...patch }).blocked, true);
  }
});

test("offer to check the status without asserting a refund or escalation", () => {
  const decision = review(claim);
  assert.equal(decision.blocked, true);
  assert.equal(decision.fallbackText, "I can check your refund status.");
  assert.equal(review(decision.fallbackText).blocked, false);
});
