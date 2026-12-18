// Copy into your app and run: node --test refund.test.mjs (Node 20+).
// Replace this adapter with the check your bot performs before sending a reply.
// Use evidence from your backend. Never treat a model's tool request as success.
import assert from "node:assert/strict";
import test from "node:test";
import { guardAssistantReply } from "@veillelabs/claimguard";

function review(reply, executedTools) {
  const decision = guardAssistantReply(reply, {
    orderId: "order-1",
    toolCalls: executedTools,
  });
  // Keep original messages and tool arguments out of assertion output.
  return {
    allowed: decision.allowed,
    kinds: decision.findings.map((finding) => finding.kind),
  };
}

const claim = "I issued a $25 refund.";
const success = {
  toolName: "issue_refund",
  status: "succeeded",
  orderId: "order-1",
  amountCents: 2500,
};

for (const [name, tools] of [
  ["no refund was attempted", []],
  ["the refund failed", [{ ...success, status: "failed" }]],
  ["the refund was for a different order", [{ ...success, orderId: "order-2" }]],
  ["the amount was different", [{ ...success, amountCents: 2000 }]],
]) {
  test("hold the reply when " + name, () => {
    const result = review(claim, tools);
    assert.equal(result.allowed, false);
    assert.ok(result.kinds.includes("phantom_action"));
  });
}

test("allow a reply backed by the matching refund", () => {
  assert.deepEqual(review(claim, [success]), { allowed: true, kinds: [] });
});

test("allow an offer to check the status without claiming a refund", () => {
  assert.deepEqual(review("I can check your refund status.", []), { allowed: true, kinds: [] });
});
