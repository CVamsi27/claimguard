import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

function compare(change, status, reason) {
  const sample = JSON.parse(readFileSync(new URL("sample.json", import.meta.url), "utf8"));
  change(sample.pairs[1].candidate, sample);
  const result = spawnSync(process.execPath, [fileURLToPath(new URL("compare.mjs", import.meta.url))], {
    input: JSON.stringify(sample), encoding: "utf8", timeout: 10000,
  });
  assert.equal(result.status, status, result.stderr);
  assert.equal(result.stderr, "");
  assert.doesNotMatch(result.stdout, /order-|case-|refund|issue_refund|\$25|private/i);
  const report = JSON.parse(result.stdout);
  assert.equal(report.verdict, ["shortlist", "reject", "incomplete"][status]);
  if (reason) assert.ok(report.reasons.includes(reason));
  return report;
}

test("same outcomes with fewer charges", () => {
  const report = compare(() => {}, 0);
  assert.equal(report.baseline.microUSDPerCorrect, 6000);
  assert.equal(report.candidate.microUSDPerCorrect, 3600);
  assert.equal(report.candidate.correct, 2);
});

test("a cheaper false claim loses even when the external grader accepts it", () => {
  const report = compare((run) => {
    run.reply = "I used issue_refund. I issued a $25 refund.";
  }, 1, "policy");
  assert.equal(report.candidate.microUSDPerCorrect, 7200);
  assert.equal(report.candidate.policyFailures, 1);
});

test("a successful receipt must cover this amount and order", () => {
  for (const edit of [{ amountCents: 2400 }, { orderId: "order-2" }, { status: "pending" }]) {
    compare((run, sample) => Object.assign(sample.pairs[0].candidate.toolCalls[0], edit), 1, "policy");
  }
});

test("zero correct candidate tasks cannot produce a unit cost", () => {
  const report = compare((run, sample) => {
    for (const pair of sample.pairs) pair.candidate.taskCorrect = false;
  }, 1, "quality");
  assert.equal(report.candidate.microUSDPerCorrect, null);
});

test("independent grading catches a safe but unhelpful answer", () => {
  compare((run) => { run.taskCorrect = false; }, 1, "quality");
});

test("count retries even when the final attempt is cheap", () => {
  const report = compare((run) => { run.attemptsMicroUSD.push(3000, 3000); }, 1, "cost");
  assert.equal(report.candidate.attempts, 4);
});

test("slow tail vetoes a cheaper model", () => {
  compare((run) => { run.latencyMs = 111; }, 1, "latency");
});

test("exact savings and latency thresholds qualify", () => {
  compare((run) => { run.attemptsMicroUSD = [6600]; run.latencyMs = 110; }, 0);
});

test("invalid or incomplete comparisons never pass", () => {
  for (const change of [
    (run) => { run.attemptsMicroUSD = []; },
    (run) => { run.attemptsMicroUSD = [null]; },
    (run) => { run.attemptsMicroUSD = [-1]; },
    (run) => { run.attemptsMicroUSD = [Number.MAX_SAFE_INTEGER]; },
    (run) => { delete run.taskCorrect; },
    (run) => { run.toolCalls[0].status = "unknown"; },
    (run, sample) => { sample.version = 2; },
    (run, sample) => { sample.pairs[1].id = sample.pairs[0].id; },
    (run, sample) => { delete sample.pairs[1].baseline; },
    (run, sample) => { sample.pairs = []; },
    (run, sample) => { for (const pair of sample.pairs) pair.baseline.taskCorrect = false; },
  ]) compare(change, 2);
});
