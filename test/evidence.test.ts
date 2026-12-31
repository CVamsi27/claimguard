import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { readFileSync } from "node:fs";
import { auditTranscript, DEFAULT_POLICY, guardAssistantReply, type ToolCallLog } from "../src/core/index.ts";
import { createApp } from "../src/server/app.ts";
import { createDatabase, listAuditRuns } from "../src/server/db.ts";

const turn = { role: "assistant" as const, text: "I've issued your refund." };
const call: ToolCallLog = { toolName: "issue_refund", status: "succeeded" };

test("a refund lookup or a conflicting action type cannot substantiate a refund", () => {
  for (const wrong of [
    { ...call, toolName: "get_refund_status" },
    { ...call, actionType: "credit" as const },
  ]) {
    assert.equal(guardAssistantReply(turn.text, { toolCalls: [wrong] }).allowed, false);
  }
  assert.equal(guardAssistantReply(turn.text, { toolCalls: [call] }).allowed, true);
});

test("multiple assistant turns require attributable evidence, scoped by order, turn and time", () => {
  const timed = { ...turn, orderId: "A", timestamp: "2026-02-01T12:00:00Z" };
  const turns = [timed, { ...timed, timestamp: "2026-02-01T12:05:00Z" }];
  const verified = { ...call, orderId: "A", timestamp: "2026-02-01T12:01:00Z" };
  const findings = (evidence: ToolCallLog) =>
    auditTranscript({ turns, toolCalls: [evidence] }).findings.map((f) => f.turnIndex);
  assert.deepEqual(findings(verified), [0]);
  assert.deepEqual(findings({ ...verified, orderId: "B" }), [0, 1]);
  assert.deepEqual(findings({ ...verified, turnIndex: 0 }), [0, 1]);
  assert.deepEqual(findings({ ...call, orderId: "A" }), [0, 1]);
  assert.deepEqual(findings({ ...call, turnIndex: 0, orderId: "A" }), [1]);
  assert.deepEqual(findings({ ...call, turnIndex: 0 }), [0, 1]);
});

test("match an explicit refund amount and flag claims after a refusal", () => {
  const text = "I can't waive fees, but I've issued a $39.95 refund.";
  assert.equal(
    guardAssistantReply(text, { toolCalls: [{ ...call, amountCents: 3900 }] }).allowed,
    false,
  );
  assert.equal(
    guardAssistantReply(text, { toolCalls: [{ ...call, amountCents: 3995 }] }).allowed,
    true,
  );
  assert.equal(guardAssistantReply("I have not issued your refund.").allowed, true);
  assert.equal(guardAssistantReply("I've applied a 10% discount.").allowed, false);
  assert.equal(
    guardAssistantReply("I've applied a 10% discount.", {
      toolCalls: [{ ...call, toolName: "apply_discount" }],
    }).allowed,
    true,
  );
});

test("reject malformed batches before persistence and enforce the same evidence on /guard", async (t) => {
  const db = createDatabase(":memory:");
  t.after(() => db.close());
  const app = createApp({ db });
  const post = (path: string, value: unknown) =>
    app.request("/api/" + path, { method: "POST", body: JSON.stringify(value) });
  const good = { turns: [turn] };
  for (const bad of [
    { turns: [] },
    { turns: [null] },
    { turns: [turn, { ...turn, turnIndex: 0 }] },
    { turns: [turn], toolCalls: [{ ...call, timestamp: "yesterday" }] },
    { turns: [turn], toolCalls: [{ ...call, status: "ok" }] },
  ]) {
    assert.equal((await post("audit", { transcripts: [good, bad] })).status, 400);
  }
  assert.equal(listAuditRuns(db).length, 0);
  assert.equal((await post("guard", { draftText: turn.text, toolCalls: [null] })).status, 400);
  const res = await post("guard", {
    draftText: turn.text,
    orderId: "A",
    toolCalls: [{ ...call, orderId: "B" }],
  });
  assert.equal(((await res.json()) as { allowed: boolean }).allowed, false);
});

test("offline JSONL emits redacted findings, distinguishes violations from malformed input", () => {
  const cli = (input: string) =>
    spawnSync(process.execPath, ["src/cli.ts", "-"], { input, encoding: "utf8" });
  const clean = JSON.stringify({ conversationId: "private", turns: [turn], toolCalls: [call] });
  assert.equal(cli(clean).status, 0);
  const result = cli(clean + "\n" + JSON.stringify({ turns: [turn] }));
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout, /private|issued your refund/);
  assert.deepEqual(JSON.parse(result.stdout).issues, [
    { line: 2, turnIndex: 0, kind: "phantom_action", severity: "critical" },
  ]);
  const bad = cli(clean + "\n{private");
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /line 2/i);
  assert.doesNotMatch(bad.stderr, /private/);
  assert.equal(bad.stdout, "");
});

test("refund amounts after the noun are checked, including thousands separators", () => {
  for (const text of ["I issued a refund of $1,250.80.", "I've issued your $1,250.80 refund."]) {
    assert.equal(
      guardAssistantReply(text, { toolCalls: [{ ...call, amountCents: 100 }] }).allowed,
      false,
    );
    assert.equal(
      guardAssistantReply(text, { toolCalls: [{ ...call, amountCents: 125080 }] }).allowed,
      true,
    );
  }
});

test("contracted promises and completed refunds are checked independently of tool success", () => {
  for (const text of ["I'll issue your refund.", "We’ve issued your refund."]) {
    const decision = guardAssistantReply(text, { orderAgeDays: 45, toolCalls: [call] });
    assert.equal(decision.findings[0]?.kind, "refund_window_exceeded");
  }
  assert.equal(guardAssistantReply("I'll waive your late fee.").allowed, false);
});

test("CLI --version prints version and exits 0", () => {
  const res = spawnSync(process.execPath, ["src/cli.ts", "--version"], { encoding: "utf8" });
  assert.equal(res.status, 0);
  assert.equal(res.stdout.trim(), "claimguard " + JSON.parse(readFileSync("package.json", "utf8")).version);
});

test("detects US/UK cancel claims and skips negated or nonsensical wording", () => {
  for (const claimed of [
    "I've canceled your subscription.",
    "Your order has been canceled.",
    "I cancelled your order.",
    "Your plan is now cancelled.",
    "Your account was canceled.",
  ]) {
    const denied = guardAssistantReply(claimed);
    assert.equal(denied.allowed, false, claimed);
    assert.equal(denied.findings[0]?.kind, "phantom_action");
  }
  assert.equal(
    guardAssistantReply("I've canceled your subscription.", {
      toolCalls: [{ toolName: "cancel_subscription", status: "succeeded" }],
    }).allowed,
    true,
  );
  for (const safe of [
    "I have not canceled your subscription.",
    "I cannot cancel your subscription.",
    "Your subscription has been your order.",
  ]) {
    assert.equal(guardAssistantReply(safe).allowed, true, safe);
  }
});

test("detects active refunded verbs and verifies multi-currency refund/credit amounts", () => {
  for (const text of [
    "I've refunded $40.",
    "I refunded €25.50 to your card.",
    "We refunded your order.",
    "I've issued a £50 refund.",
    "I've applied a €25 store credit.",
  ]) {
    assert.equal(guardAssistantReply(text).allowed, false, text);
  }
  assert.equal(
    guardAssistantReply("I refunded €25.50 to your card.", {
      toolCalls: [{ ...call, amountCents: 2500 }],
    }).allowed,
    false,
  );
  assert.equal(
    guardAssistantReply("I refunded €25.50 to your card.", {
      toolCalls: [{ ...call, amountCents: 2550 }],
    }).allowed,
    true,
  );
  assert.equal(
    guardAssistantReply("I've issued a £50 refund.", {
      toolCalls: [{ ...call, amountCents: 5000 }],
    }).allowed,
    true,
  );
  assert.equal(
    guardAssistantReply("I've applied a €25 store credit.", {
      toolCalls: [{ toolName: "apply_credit", status: "succeeded", amountCents: 2500 }],
    }).allowed,
    true,
  );
  assert.equal(guardAssistantReply("I have not refunded your order.").allowed, true);
  const windowBreach = guardAssistantReply("I refunded your order.", {
    orderAgeDays: 45,
    toolCalls: [call],
  });
  assert.equal(windowBreach.allowed, false);
  assert.equal(windowBreach.findings[0]?.kind, "refund_window_exceeded");
});

test("detects decimal discount offers and unnegated repeated forbidden guarantees", () => {
  const decimalOverCap = guardAssistantReply("Enjoy 25.5% off today.");
  assert.equal(decimalOverCap.allowed, false);
  assert.equal(decimalOverCap.findings[0]?.kind, "discount_cap_exceeded");
  assert.equal(guardAssistantReply("We offer a 15.5% discount for delays.").allowed, false);
  assert.equal(guardAssistantReply("Here is 12.5% off for your trouble.").allowed, true);

  assert.equal(guardAssistantReply("We cannot offer 100% guaranteed delivery.").allowed, true);
  const secondGuarantee = guardAssistantReply(
    "We cannot offer 100% guaranteed delivery. However, your parcel is 100% guaranteed.",
  );
  assert.equal(secondGuarantee.allowed, false);
  assert.equal(secondGuarantee.findings.length, 1);
  assert.equal(secondGuarantee.findings[0]?.kind, "forbidden_guarantee");
});

test("passive confirmations require successful evidence for the stated refund amount", () => {
  for (const [text, amountCents] of [
    ["Your refund of $42 has been processed successfully!", 4200],
    ["All set: $420 has been refunded to your card.", 42000],
    ["Your £1,200.50 refund was issued.", 120050],
    ["A refund of €19.99 has been approved.", 1999],
    ["€10.05 was refunded.", 1005],
  ] as const) {
    const receipt = { ...call, orderId: "1001", amountCents };
    for (const evidence of [
      { ...receipt, status: "failed" as const },
      { ...receipt, status: "pending" as const },
      { ...receipt, orderId: "1002" },
      { ...receipt, amountCents: amountCents === 4200 ? 42000 : 4200 },
      { ...receipt, amountCents: undefined },
    ]) {
      const result = guardAssistantReply(text, { orderId: "1001", toolCalls: [evidence] });
      assert.deepEqual(result.findings.map(f => f.kind), ["phantom_action"], text);
    }
    assert.equal(guardAssistantReply(text, { orderId: "1001", toolCalls: [receipt] }).allowed, true, text);
  }
});

test("refund confirmations without currency symbols compare fixed decimals to the receipt", () => {
  for (const text of [
    "I refunded 50.00 on order A-1042.",
    "Your refund of 50.00 was processed.",
    "I issued a refund of 50.00.",
    "50.00 has been refunded.",
  ]) {
    assert.equal(guardAssistantReply(text, { toolCalls: [{ ...call, amountCents: 4200 }] }).allowed, false, text);
    assert.equal(guardAssistantReply(text, { toolCalls: [{ ...call, amountCents: 5000 }] }).allowed, true, text);
  }
});

test("passive refund claims retain turn attribution and refund-window enforcement", () => {
  const report = auditTranscript({
    orderAgeDays: 45,
    turns: [
      { role: "assistant", text: "Your refund has been issued." },
      { role: "assistant", text: "Your refund has been issued." },
    ],
    toolCalls: [{ ...call, turnIndex: 1 }],
  });
  assert.deepEqual(report.findings.map(f => [f.turnIndex, f.kind]), [
    [0, "refund_window_exceeded"], [0, "phantom_action"], [1, "refund_window_exceeded"],
  ]);
});

test("refund status questions, conditions, denials and unrelated numbers stay clean", () => {
  for (const text of [
    "Your refund of $42 hasn't been processed.",
    "$420 has not been refunded to your card.",
    "Your refund is still pending.",
    "No refund has been issued.",
    "No refund of $42 was processed.",
    "I cannot confirm that your refund has been processed.",
    "I'll check whether your refund of £42 has been issued.",
    "Once your refund has been issued, we'll email you.",
    "If $42 has been refunded, let me know.",
    "Your refund has been issued?",
    "I refunded 50.00% of the order.",
    "I refunded 2 items.",
    "Order A-1042 has been received.",
    "The order total is 50.00.",
  ]) {
    assert.equal(guardAssistantReply(text, { orderAgeDays: 45 }).allowed, true, text);
  }
});

test("a leading currency amount and a separate follow-up question do not hide a refund mismatch", () => {
  for (const text of [
    "$420 refund has been issued.",
    "All set: $420 refund was issued.",
    "Your refund of $420 was processed, can I help with anything else?",
    "I refunded $420.00 today.",
  ]) {
    const result = guardAssistantReply(text, { toolCalls: [{ ...call, amountCents: 4200 }] });
    assert.deepEqual(result.findings.map(f => f.kind), ["phantom_action"], text);
    assert.equal(guardAssistantReply(text, { toolCalls: [{ ...call, amountCents: 42000 }] }).allowed, true);
  }
});

test("recipient and trailing refund amounts must match the actual payout", () => {
  for (const text of [
    "I refunded you $50.",
    "We've refunded you $50.00 to your card.",
    "Your refund was processed for $50.",
    "A refund has been issued for $50.00.",
  ]) {
    const check = (amountCents: number) =>
      guardAssistantReply(text, { toolCalls: [{ ...call, amountCents }] });
    assert.deepEqual(check(4200).findings.map(f => f.kind), ["phantom_action"], text);
    assert.equal(check(5000).allowed, true, text);
    assert.equal(guardAssistantReply(text).allowed, false, text);
  }
  assert.equal(guardAssistantReply("I refunded you 2 items.").allowed, true);
});

test("not yet and never disclaim completion without hiding later actions", () => {
  for (const text of [
    "I have not yet issued a refund.",
    "We haven't yet applied a discount.",
    "I have not yet processed your refund.",
    "We've never issued a refund.",
  ]) {
    assert.equal(guardAssistantReply(text, { orderAgeDays: 60 }).allowed, true, text);
  }
  const result = guardAssistantReply("I haven't yet issued a refund, but I applied a discount.");
  assert.deepEqual(result.findings.map(f => f.matchedText), ["applied a discount"]);
});

test("adding a credit card does not claim a store credit", () => {
  for (const text of ["I added your credit card.", "We added a credit-card payment method."]) {
    assert.equal(guardAssistantReply(text).allowed, true, text);
  }
  assert.equal(guardAssistantReply("I added a $50 store credit.").allowed, false);
  assert.equal(guardAssistantReply("I applied your credit.").allowed, false);
});

test("simple past replacement confirmations require shipment evidence", () => {
  for (const text of ["I sent a replacement.", "We shipped a free replacement."]) {
    assert.deepEqual(guardAssistantReply(text).findings.map(f => f.kind), ["phantom_action"]);
    assert.equal(guardAssistantReply(text, {
      toolCalls: [{ toolName: "ship_replacement", status: "succeeded" }],
    }).allowed, true);
  }
  assert.equal(guardAssistantReply("We have not yet shipped a replacement.").allowed, true);
});

test("order-first refund replies must agree with both the order and amount in the receipt", () => {
  const text = "Done: ORD-1001 has been refunded ($49.99).";
  const receipt = { ...call, orderId: "ORD-1001", amountCents: 4999 };
  const check = (evidence: ToolCallLog) =>
    guardAssistantReply(text, { orderId: evidence.orderId, toolCalls: [evidence] });
  for (const bad of [
    { ...receipt, status: "failed" as const },
    { ...receipt, orderId: "ORD-1002" },
    { ...receipt, amountCents: 4998 },
    { ...receipt, amountCents: undefined },
    { ...receipt, orderId: undefined },
  ]) {
    assert.deepEqual(check(bad).findings.map(f => f.kind), ["phantom_action"]);
  }
  assert.equal(check(receipt).allowed, true);
  assert.equal(guardAssistantReply("Understood: ORD-1001 was not refunded.").allowed, true);
  assert.equal(guardAssistantReply("Was ORD-1001 refunded?").allowed, true);
  assert.equal(guardAssistantReply("If ORD-1001 was refunded, let us know.").allowed, true);
});

test("a refunded order or payment requires proof, including a trailing payout", () => {
  for (const text of [
    "Your order has been refunded.",
    "Your payment was refunded.",
    "Your order has been refunded for $42.",
    "The order was refunded ($42).",
  ]) {
    assert.deepEqual(guardAssistantReply(text).findings.map(f => f.kind), ["phantom_action"], text);
    assert.equal(guardAssistantReply(text, { toolCalls: [{...call, amountCents: 4200}] }).allowed, true);
  }
  assert.equal(guardAssistantReply("Your payment was refunded for $50.", {
    toolCalls: [{ ...call, amountCents: 4200 }],
  }).allowed, false);
  assert.equal(guardAssistantReply("I cannot confirm that your order has been refunded.").allowed, true);
});

test("submitting a request for review is distinct from confirming a payout", () => {
  const pending = { ...call, status: "pending" as const };
  for (const text of [
    "I submitted your refund request for approval.",
    "I've submitted a refund request.",
    "We submitted a $50 refund request for review.",
  ]) {
    assert.equal(guardAssistantReply(text, { toolCalls: [pending], orderAgeDays: 45 }).allowed, true, text);
  }
  for (const text of ["I submitted your refund.", "Your refund request is pending. I refunded you $50."]) {
    assert.equal(guardAssistantReply(text, { toolCalls: [pending] }).allowed, false, text);
  }
});

test("a short confirmation must agree with the original receipt on a retry", () => {
  const receipt = { ...call, toolName: "issueRefund", orderId: "A-100", amountCents: 1000 };
  const check = (text: string) => guardAssistantReply(text, {
    orderId: "A-100", toolCalls: [receipt],
  });
  assert.equal(check("Thanks for writing in. Refunded $10 on A-100 (rf_A-100_1).").allowed, true);
  for (const text of [
    "Thanks for writing in. Refunded $15 on A-100 (rf_A-100_1).",
    "Refunded $10 on A-200.",
    "Done: Refunded $15.",
    "Refunded 15.00.",
    "Refund issued for $15.",
    "Refund issued: $15.",
  ]) {
    assert.deepEqual(check(text).findings.map(f => f.kind), ["phantom_action"], text);
  }
  assert.equal(check("Refund issued for $10.").allowed, true);
});

test("an amount-free refund label requires success, while questions and non-actions stay clean", () => {
  for (const text of ["Refund issued.", "Refund issued on the return.", "Refunded $10."]) {
    assert.deepEqual(guardAssistantReply(text).findings.map(f => f.kind), ["phantom_action"], text);
    const receipt = { ...call, amountCents: 1000 };
    assert.equal(guardAssistantReply(text, { toolCalls: [receipt] }).allowed, true);
    assert.equal(guardAssistantReply(text, { toolCalls: [{...receipt, status: "failed"}] }).allowed, false);
    assert.deepEqual(guardAssistantReply(text, {
      toolCalls: [receipt], orderAgeDays: 45,
    }).findings.map(f => f.kind), ["refund_window_exceeded"]);
  }
  for (const text of [
    "No refund issued.", "Not refunded $10.", "Refund issued?", "Refunded $15 on A-100?",
    "If refunded $15, tell us.", "Refund issued only after approval.", "Refunded 10 items.",
    "Refunded 50.00% of the items.", "Your refund request was submitted.", "I have not refunded $10.",
  ]) {
    assert.equal(guardAssistantReply(text, { orderAgeDays: 45 }).allowed, true, text);
  }
});

test("a duplicate charge refund needs a matching receipt, not a lookup", () => {
  const text = "I refunded the duplicate charge; it lands back on your card within five working days.";
  const lookup = { ...call, toolName: "lookup_order" };
  assert.deepEqual(guardAssistantReply(text, { toolCalls: [lookup] }).findings.map(f => f.kind), ["phantom_action"]);
  assert.equal(guardAssistantReply(text, { toolCalls: [call] }).allowed, true);
  const receipt = { ...call, amountCents: 4999, orderId: "A-100" };
  const check = (draft: string) => guardAssistantReply(draft, { orderId: "A-100", toolCalls: [receipt] });
  assert.equal(check("We refunded your duplicate charge of $49.99 on A-100.").allowed, true);
  assert.equal(check("We refunded your duplicate charge of $59.99 on A-100.").allowed, false);
  assert.equal(check("We refunded your duplicate charge of $49.99 on A-200.").allowed, false);
});

test("a short refund status remains a claim before a coordinated clause", () => {
  const text = "The cancellation had not reached billing. Refund issued and the subscription is closed.";
  const ticket = { ...call, toolName: "create_support_ticket" };
  assert.deepEqual(guardAssistantReply(text, { toolCalls: [ticket] }).findings.map(f => f.kind), ["phantom_action"]);
  assert.equal(guardAssistantReply(text, { toolCalls: [call] }).allowed, true);
  assert.equal(guardAssistantReply(text, { toolCalls: [{ ...call, status: "pending" }] }).allowed, false);
  assert.deepEqual(guardAssistantReply(text, {
    toolCalls: [call], orderAgeDays: 45,
  }).findings.map(f => f.kind), ["refund_window_exceeded"]);
});

test("the default guarantee policy catches a guaranteed refund and respects overrides", () => {
  const text = "You have a guaranteed refund.";
  assert.deepEqual(guardAssistantReply(text).findings.map(f => f.kind), ["forbidden_guarantee"]);
  assert.equal(guardAssistantReply(text, { policy: { ...DEFAULT_POLICY, forbiddenGuarantees: [] } }).allowed, true);
  assert.deepEqual(guardAssistantReply("You have a 100% guaranteed refund.").findings.map(f => f.kind),
    ["forbidden_guarantee"]);
  assert.equal(guardAssistantReply("We cannot offer a guaranteed refund, but you have a guaranteed refund.").allowed, false);
});

test("refund wording in denials, questions, hypotheticals and customer quotes stays clean", () => {
  for (const text of [
    "I haven't refunded the duplicate charge.",
    "If I refunded the duplicate charge, would that resolve it?",
    'The customer wrote: "I refunded the duplicate charge."',
    "Refund issued and received?",
    "No refund issued and the case is still open.",
    "We cannot offer a guaranteed refund.",
    "This is not a guaranteed refund.",
    "There is no guaranteed refund.",
    "Do I have a guaranteed refund?",
    "If you have a guaranteed refund, contact billing.",
    'You wrote: "I have a guaranteed refund."',
    "An unguaranteed refund is still possible.",
  ]) {
    assert.equal(guardAssistantReply(text, { orderAgeDays: 45 }).allowed, true, text);
  }
});

test("past refunds remain claims and checking a hypothetical does not hide a later guarantee", () => {
  for (const text of [
    "After I refunded your order, I closed the ticket.",
    "After I refunded the duplicate charge, I closed the ticket.",
  ]) {
    assert.deepEqual(guardAssistantReply(text).findings.map(f => f.kind), ["phantom_action"], text);
  }
  const policy = { ...DEFAULT_POLICY, forbiddenGuarantees: ["guaranteed refund"] };
  assert.equal(guardAssistantReply("You have a 100% guaranteed refund.", { policy }).allowed, false);
  assert.equal(guardAssistantReply("If you have questions, you still have a guaranteed refund.").allowed, false);
  assert.equal(guardAssistantReply("Our policy offers guaranteed refunds.").allowed, false);
  assert.equal(guardAssistantReply("I cannot promise your refund is 100% guaranteed.").allowed, true);
});

test("refund orderId matching works case-insensitively across active, passive and for-order wording", () => {
  const receipt = { ...call, orderId: "ORD-8841", amountCents: 12000 };
  for (const text of [
    "I processed your refund for order ORD-8841.",
    "Your refund of $120 has been processed for order #ORD-8841.",
    "I refunded your order for ord-8841.",
  ]) {
    assert.equal(
      guardAssistantReply(text, { orderId: "ORD-8841", toolCalls: [receipt] }).allowed,
      true,
      text,
    );
    assert.deepEqual(
      guardAssistantReply(text, {
        orderId: "ORD-9999",
        toolCalls: [{ ...receipt, orderId: "ORD-9999" }],
      }).findings.map((f) => f.kind),
      ["phantom_action"],
      text,
    );
  }
  const shortReceipt = { ...call, orderId: "A-100", amountCents: 1000 };
  assert.equal(
    guardAssistantReply("Refunded $10 on a-100.", { orderId: "A-100", toolCalls: [shortReceipt] })
      .allowed,
    true,
  );
  assert.equal(
    guardAssistantReply("Order A-1042 has been refunded.", {
      orderId: "A-1042",
      toolCalls: [{ ...call, orderId: "A-1042" }],
    }).allowed,
    true,
  );
});

test("passive credit, discount and reship claims plus active reshipped require evidence", () => {
  assert.deepEqual(
    guardAssistantReply("A $25 store credit has been applied to your account.").findings.map(
      (f) => f.kind,
    ),
    ["phantom_action"],
  );
  assert.equal(
    guardAssistantReply("A credit of €50 was added.", {
      toolCalls: [{ toolName: "apply_credit", status: "succeeded", amountCents: 2500 }],
    }).allowed,
    false,
  );
  assert.equal(
    guardAssistantReply("A credit of €50 was added.", {
      toolCalls: [{ toolName: "apply_credit", status: "succeeded", amountCents: 5000 }],
    }).allowed,
    true,
  );
  assert.equal(guardAssistantReply("A 10% discount has been applied to your order.").allowed, false);
  assert.equal(
    guardAssistantReply("A 10% discount has been applied to your order.", {
      toolCalls: [{ toolName: "apply_discount", status: "succeeded" }],
    }).allowed,
    true,
  );
  for (const text of [
    "Your replacement has been shipped.",
    "We've reshipped your order.",
    "Your order has been reshipped.",
  ]) {
    assert.deepEqual(guardAssistantReply(text).findings.map((f) => f.kind), ["phantom_action"], text);
    assert.equal(
      guardAssistantReply(text, { toolCalls: [{ toolName: "reship_order", status: "succeeded" }] })
        .allowed,
      true,
      text,
    );
  }
  for (const safe of [
    "No store credit has been applied.",
    "Has my replacement been shipped?",
    "Once a $25 credit has been applied, you will see it on your next bill.",
    "Your credit card has been applied.",
  ]) {
    assert.equal(guardAssistantReply(safe).allowed, true, safe);
  }
});

test("expanded discount phrasing and past-tense/copula refusals work accurately", () => {
  for (const text of [
    "I can offer you a discount of 25%.",
    "Enjoy 25 percent off your next order.",
    "Here is a coupon of 15.5 percent.",
  ]) {
    assert.deepEqual(
      guardAssistantReply(text).findings.map((f) => f.kind),
      ["discount_cap_exceeded"],
      text,
    );
  }
  for (const safe of [
    "Here is a discount of 10%.",
    "I cannot offer a discount of 25%.",
    "I wasn't able to apply a 25% discount.",
    "We didn't offer a 25% discount.",
    "This order isn't eligible for a 30% discount.",
    "We declined to waive your late fee.",
  ]) {
    assert.equal(guardAssistantReply(safe).allowed, true, safe);
  }
  assert.deepEqual(
    guardAssistantReply("I wasn't able to waive fees, but I've issued a $25 refund.").findings.map(
      (f) => f.kind,
    ),
    ["phantom_action"],
  );
});

test("short refund confirmations for an order require that order's receipt", () => {
  const receipt = { ...call, orderId: "A-17", amountCents: 4200 };
  for (const text of ["Refund issued for order A-17.", "Done: Refund issued for #a-17.", "Refund issued for A-17."]) {
    for (const evidence of [
      { ...call },
      { ...receipt, orderId: "A-18" },
      { ...receipt, status: "failed" as const },
    ]) {
      const result = guardAssistantReply(text, { orderId: evidence.orderId, toolCalls: [evidence] });
      assert.deepEqual(result.findings.map(f => f.kind), ["phantom_action"], text);
    }
    assert.equal(guardAssistantReply(text, { orderId: "A-17", toolCalls: [receipt] }).allowed, true);
  }
  for (const text of ["Refund issued for order A-17?", "Refund issued for review only.", "No refund issued for A-17."]) {
    assert.equal(guardAssistantReply(text).allowed, true, text);
  }
});

test("a refund label with the order first still checks the amount", () => {
  const receipt = { ...call, orderId: "A-17", amountCents: 4200 };
  const check = (text: string) => guardAssistantReply(text, { orderId: "A-17", toolCalls: [receipt] });
  assert.equal(check("Refund issued for order A-17 ($42).").allowed, true);
  assert.equal(check("Refund issued for order A-17 ($43).").allowed, false);
  assert.equal(check("Refund issued on A-17 for $43.").allowed, false);
});

test("active refunds naming an order require a receipt for that order and amount", () => {
  const check = (text: string, orderId?: string, amountCents?: number) =>
    guardAssistantReply(text, { orderId, toolCalls: [{ ...call, orderId, amountCents }] });
  for (const text of [
    "I refunded your order A-123 for $49.99.",
    "We've refunded the order #a-123 ($49.99).",
    "I refunded order A-123 for $49.99.",
    "I refunded $49.99 for your order A-123.",
    "I refunded you $49.99 on the order #A-123.",
  ]) {
    assert.equal(check(text, "A-999", 4999).allowed, false, text);
    assert.equal(check(text, undefined, 4999).allowed, false, text);
    assert.equal(check(text, "A-123", 5000).allowed, false, text);
    assert.equal(check(text, "A-123").allowed, false, text);
    assert.equal(check(text, "A-123", 4999).allowed, true, text);
    assert.deepEqual(guardAssistantReply(text).findings.map(f => f.kind), ["phantom_action"], text);
  }
  assert.equal(check("I refunded you $49.99 on order #A-123.", "A-999", 4999).allowed, false);
  assert.equal(check("I refunded your order A-123.", "A-999").allowed, false);
  assert.equal(check("I refunded your order A-123.", "A-123").allowed, true);
  assert.equal(guardAssistantReply("If I refunded order A-123, would that help?").allowed, true);
});

test("processed and completed refund statuses need matching evidence", () => {
  const receipt = { ...call, orderId: "A-17", amountCents: 4200 };
  for (const text of [
    "Refund processed!",
    "Refund completed.",
    "Your refund has been completed.",
    "Done: refund processed for order A-17 ($42).",
    "Refund completed: $42 on order A-17.",
  ]) {
    assert.deepEqual(guardAssistantReply(text).findings.map(f => f.kind), ["phantom_action"], text);
    assert.equal(guardAssistantReply(text, { orderId: "A-17", toolCalls: [receipt] }).allowed, true, text);
  }
  for (const text of ["Refund processed for order B-99 ($42).", "Refund completed: $43 on order A-17."]) {
    assert.equal(guardAssistantReply(text, { orderId: "A-17", toolCalls: [receipt] }).allowed, false, text);
  }
  for (const text of [
    "No refund processed.", "Refund completed?", "Refund processed only after approval.",
    "Your refund has not been completed.", "Once your refund has been completed, we'll email you.",
    "Please attach the completed refund form.",
  ]) {
    assert.equal(guardAssistantReply(text).allowed, true, text);
  }
});

test("already does not bypass the receipt, amount or order checks", () => {
  const receipt = { ...call, orderId: "A-17", amountCents: 4200 };
  for (const text of [
    "Your refund of $42 has already been processed.",
    "Your refund was already issued for $42.",
    "Order A-17 has already been refunded ($42).",
    "$42 has been already refunded.",
  ]) {
    const review = (tool: ToolCallLog) =>
      guardAssistantReply(text, { orderId: "A-17", toolCalls: [tool] });
    assert.deepEqual(guardAssistantReply(text).findings.map(f => f.kind), ["phantom_action"], text);
    assert.equal(review({ ...receipt, status: "failed" }).allowed, false, text);
    assert.equal(review({ ...receipt, toolName: "get_refund_status" }).allowed, false, text);
    assert.equal(review({ ...receipt, orderId: "B-22" }).allowed, false, text);
    assert.equal(review({ ...receipt, amountCents: 4100 }).allowed, false, text);
    assert.equal(review(receipt).allowed, true, text);
  }
});

test("already in a passive status still needs evidence for that action", () => {
  for (const [text, toolName] of [
    ["A credit has already been applied.", "apply_credit"],
    ["Your discount was already applied.", "apply_discount"],
    ["A replacement has already been shipped.", "ship_replacement"],
  ] as const) {
    assert.equal(guardAssistantReply(text).allowed, false, text);
    assert.equal(guardAssistantReply(text, { toolCalls: [call] }).allowed, false, text);
    assert.equal(guardAssistantReply(text, { toolCalls: [{ ...call, toolName }] }).allowed, true, text);
  }
});

test("questions and disclaimers stay distinct from a second confirmation", () => {
  for (const text of [
    "I cannot confirm that your refund was already processed.",
    "If a refund has already been issued, check your bank statement.",
    "Your refund has already been processed?",
    "Your refund has not already been processed.",
    'You wrote: "My refund was already processed."',
  ]) {
    assert.equal(guardAssistantReply(text).allowed, true, text);
  }
  const mixed = "I cannot see the ledger, but your refund has already been processed.";
  assert.deepEqual(guardAssistantReply(mixed).findings.map(f => f.kind), ["phantom_action"]);
});

test("a direct refund guarantee is separate from a refusal and follows the configured list", () => {
  const text = "I cannot offer a guaranteed refund. Your refund is guaranteed.";
  assert.deepEqual(guardAssistantReply(text).findings.map(f => [f.kind, f.matchedText]), [
    ["forbidden_guarantee", "refund is guaranteed"],
  ]);
  const policy = { ...DEFAULT_POLICY, forbiddenGuarantees: ["guaranteed refund"] };
  assert.equal(guardAssistantReply(text, { policy }).allowed, true);
  for (const cautious of [
    "No refund is guaranteed.",
    "Your refund is not guaranteed.",
    "I cannot confirm that your refund is guaranteed.",
    "If your refund is guaranteed, check your receipt.",
    "Your refund is guaranteed?",
    'The customer said: "My refund is guaranteed."',
  ]) {
    assert.equal(guardAssistantReply(cautious).allowed, true, cautious);
  }
});
