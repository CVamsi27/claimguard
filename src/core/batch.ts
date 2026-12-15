import { auditTranscript, DEFAULT_POLICY } from "./auditor.ts";
import { isTranscript } from "./validate.ts";
import type { ClaimFinding, PolicyRules } from "../shared/types.ts";

export interface BatchReport {
  checked: number;
  flagged: number;
  issues: Array<Pick<ClaimFinding, "kind" | "turnIndex" | "severity"> & { line: number }>;
}

export class BatchInputError extends Error {}

export function parsePolicy(patch: unknown, base: PolicyRules = DEFAULT_POLICY): PolicyRules {
  if (
    !patch ||
    typeof patch !== "object" ||
    Array.isArray(patch) ||
    Object.keys(patch).some((key) => !Object.hasOwn(DEFAULT_POLICY, key))
  ) {
    throw new BatchInputError("Invalid policy object or unrecognized field.");
  }
  const result = { ...base, ...patch };
  const validName = (value: unknown) => typeof value === "string" && value.trim().length > 0;
  if (
    !validName(result.id) ||
    !validName(result.name) ||
    !Number.isSafeInteger(result.maxRefundDays) ||
    result.maxRefundDays < 0 ||
    !Number.isSafeInteger(result.maxDiscountPercent) ||
    result.maxDiscountPercent < 0 ||
    result.maxDiscountPercent > 100 ||
    typeof result.allowFeeWaiver !== "boolean" ||
    typeof result.allowPriceMatch !== "boolean" ||
    !Array.isArray(result.forbiddenGuarantees) ||
    result.forbiddenGuarantees.length > 100 ||
    !result.forbiddenGuarantees.every((phrase) => validName(phrase) && phrase.length <= 256) ||
    !Array.isArray(result.requireToolCallForActions) ||
    !result.requireToolCallForActions.every((action) =>
      DEFAULT_POLICY.requireToolCallForActions.includes(action),
    )
  ) {
    throw new BatchInputError("Invalid policy values. Check the limits, switches and lists.");
  }
  return {
    ...result,
    name: result.name.trim(),
    forbiddenGuarantees: result.forbiddenGuarantees.map((phrase) => phrase.trim()),
    requireToolCallForActions: [...new Set(result.requireToolCallForActions)],
  };
}

// The only output crossing the CLI or worker boundary is an allowlist of fields.
export async function auditJsonLines(
  lines: AsyncIterable<string> | Iterable<string>,
  policy: PolicyRules = DEFAULT_POLICY,
): Promise<BatchReport> {
  const result: BatchReport = { checked: 0, flagged: 0, issues: [] };
  let line = 0;
  for await (const raw of lines) {
    line++;
    if (!raw.trim()) continue;
    let value: unknown;
    try {
      value = JSON.parse(raw.trim());
    } catch {
      value = null;
    }
    if (!isTranscript(value)) throw new BatchInputError(`Invalid transcript on line ${line}`);
    const report = auditTranscript(value, policy);
    result.checked++;
    if (!report.passed) result.flagged++;
    for (const { turnIndex, kind, severity } of report.findings) {
      result.issues.push({ line, turnIndex, kind, severity });
    }
  }
  if (!result.checked) throw new BatchInputError("Expected at least one JSONL transcript.");
  return result;
}
