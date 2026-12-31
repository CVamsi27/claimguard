import assert from "node:assert/strict";
import test from "node:test";
import { auditTranscript, guardAssistantReply, isTranscript } from "../src/core/index.ts";
import { createApp } from "../src/server/app.ts";
import { createDatabase } from "../src/server/db.ts";

const text = "I issued a $25 refund.";
const turn = { role: "assistant" as const, text, orderId: "order-1", operationId: "second" };
const receipt = {
  orderId: "order-1", toolName: "issue_refund", status: "succeeded" as const, amountCents: 2500,
};

test("a first refund cannot substantiate another refund on the same order", () => {
  const prior = { ...receipt, operationId: "first" };
  const retry = { ...receipt, operationId: "second", status: "failed" as const };
  const options = { ...turn, toolCalls: [prior, retry] };
  assert.equal(guardAssistantReply(text, options).allowed, false);
  assert.equal(auditTranscript({ turns: [turn], toolCalls: [prior, retry] }).passed, false);
  assert.equal(guardAssistantReply(text, { ...turn, toolCalls: [receipt] }).allowed, false);
  assert.equal(guardAssistantReply(text, { orderId: turn.orderId, toolCalls: [prior] }).allowed, false);
});

test("a matching operation still requires valid order, amount and timing", () => {
  const ok = { ...receipt, operationId: "second" };
  for (const bad of [{ ...ok, amountCents: 100 }, { ...ok, orderId: "wrong" }, { ...ok, turnIndex: 1 }]) {
    assert.equal(guardAssistantReply(text, { ...turn, toolCalls: [bad] }).allowed, false);
  }
  assert.equal(guardAssistantReply(text, { ...turn, toolCalls: [ok] }).allowed, true);
  assert.equal(guardAssistantReply(text, { orderId: turn.orderId, toolCalls: [receipt] }).allowed, true);
});

test("blank or non-string operation IDs cannot become evidence", () => {
  for (const operationId of ["", "  ", 9, null]) {
    assert.equal(isTranscript({ turns: [{ ...turn, operationId }] }), false);
    assert.equal(isTranscript({ turns: [turn], toolCalls: [{ ...receipt, operationId }] }), false);
  }
  const blank = { ...receipt, operationId: " " };
  const options = { ...turn, operationId: " ", toolCalls: [blank] };
  assert.equal(guardAssistantReply(text, options).allowed, false);
});

test("the guard endpoint preserves operation scope without echoing identifiers", async (t) => {
  const db = createDatabase(":memory:");
  t.after(() => db.close());
  const app = createApp({ db });
  const check = (operationId: unknown) => app.request("/api/guard", {
    method: "POST",
    body: JSON.stringify({ draftText: text, orderId: turn.orderId, operationId,
      toolCalls: [{ ...receipt, operationId: "private-1" }] }),
  });
  assert.equal((await check("  ")).status, 400);
  const result = await check("private-2");
  assert.equal(result.status, 200);
  const data = await result.text();
  assert.equal(JSON.parse(data).allowed, false);
  assert.doesNotMatch(data, /private-[12]/);
  assert.equal((await (await check("private-1")).json() as { allowed: boolean }).allowed, true);
});
