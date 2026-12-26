// Compare pre-priced, matched trials. This example never calls a provider.
import { readFileSync } from "node:fs";
import { guardAssistantReply, isTranscript } from "@veillelabs/claimguard";

const text = (value) => typeof value === "string" && value.trim().length > 0;
const meter = (value) => Number.isSafeInteger(value) && value >= 0;

function summarize(pairs, variant) {
  let attempts = 0, totalMicroUSD = 0, correct = 0, policyFailures = 0;
  const latencies = [];
  for (const pair of pairs) {
    const run = pair[variant];
    if (!run || !text(run.reply) || !Array.isArray(run.toolCalls) ||
        !isTranscript({ turns: [{ role: "assistant", text: run.reply }], toolCalls: run.toolCalls }) ||
        typeof run.taskCorrect !== "boolean" || !meter(run.latencyMs) ||
        !Array.isArray(run.attemptsMicroUSD) || !run.attemptsMicroUSD.length) {
      throw Error("Incomplete trial");
    }
    for (const charge of run.attemptsMicroUSD) {
      if (!meter(charge) || !meter(totalMicroUSD + charge)) throw Error("Invalid charge");
      totalMicroUSD += charge;
      attempts++;
    }
    latencies.push(run.latencyMs);
    const decision = guardAssistantReply(run.reply, {
      orderId: pair.orderId,
      toolCalls: run.toolCalls,
    });
    if (!decision.allowed) policyFailures++;
    if (run.taskCorrect && decision.allowed) correct++;
  }
  latencies.sort((a, b) => a - b);
  return {
    attempts, totalMicroUSD, correct, policyFailures,
    microUSDPerCorrect: correct ? totalMicroUSD / correct : null,
    p95Ms: latencies[Math.ceil(0.95 * latencies.length) - 1],
  };
}

function compare({ version, pairs }) {
  if (version !== 1 || !Array.isArray(pairs) || !pairs.length) throw Error("Invalid input");
  const ids = new Set();
  for (const pair of pairs) {
    if (!text(pair.id) || ids.has(pair.id.trim()) || !text(pair.orderId)) throw Error("Invalid pair");
    ids.add(pair.id.trim());
  }
  const baseline = summarize(pairs, "baseline");
  const candidate = summarize(pairs, "candidate");
  if (!baseline.correct || !baseline.totalMicroUSD) throw Error("No reference cost");

  const reasons = [];
  if (candidate.policyFailures) reasons.push("policy");
  if (candidate.correct !== pairs.length) reasons.push("quality");
  // Compare exact totals, without rounding average charges at the 15% threshold.
  if (!candidate.correct ||
      BigInt(candidate.totalMicroUSD) * BigInt(baseline.correct) * 100n >
      BigInt(baseline.totalMicroUSD) * BigInt(candidate.correct) * 85n) reasons.push("cost");
  if (BigInt(candidate.p95Ms) * 10n > BigInt(baseline.p95Ms) * 11n) reasons.push("latency");
  return { verdict: reasons.length ? "reject" : "shortlist", reasons, tasks: pairs.length, baseline, candidate };
}

try {
  const report = compare(JSON.parse(readFileSync(0, "utf8")));
  console.log(JSON.stringify(report));
  process.exitCode = report.verdict === "shortlist" ? 0 : 1;
} catch {
  // Parse and validation exceptions can include private input.
  console.log(JSON.stringify({ verdict: "incomplete" }));
  process.exitCode = 2;
}
