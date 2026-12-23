import { auditTranscript, DEFAULT_POLICY } from "./auditor.ts";
import { isTranscript } from "./validate.ts";
import type { ClaimFinding, ClaimFindingKind, ClaimSeverity, PolicyRules } from "../shared/types.ts";

// Widened to `string` on purpose: without the annotation this infers the
// literal type "0.3.3", so every release would be a type-level breaking
// change for consumers that import it.
export const PACKAGE_VERSION: string = "0.3.3";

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

const SARIF_RULES: ReadonlyArray<{
  id: ClaimFindingKind;
  name: string;
  shortDescription: { text: string };
  defaultConfiguration: { level: "error" | "warning" | "note" };
  helpUri: string;
  properties: { tags: string[] };
}> = [
  {
    id: "phantom_action",
    name: "PhantomAction",
    shortDescription: {
      text: "Assistant claimed a backend action completed without matching succeeded tool evidence.",
    },
    defaultConfiguration: { level: "error" },
    helpUri: "https://github.com/CVamsi27/claimguard#what-it-detects",
    properties: { tags: ["ai-guardrail", "policy-audit"] },
  },
  {
    id: "refund_window_exceeded",
    name: "RefundWindowExceeded",
    shortDescription: {
      text: "Assistant promised or cited a refund window exceeding the configured maxRefundDays policy.",
    },
    defaultConfiguration: { level: "error" },
    helpUri: "https://github.com/CVamsi27/claimguard#what-it-detects",
    properties: { tags: ["ai-guardrail", "policy-audit"] },
  },
  {
    id: "discount_cap_exceeded",
    name: "DiscountCapExceeded",
    shortDescription: {
      text: "Assistant offered a percentage discount above the configured maxDiscountPercent limit.",
    },
    defaultConfiguration: { level: "error" },
    helpUri: "https://github.com/CVamsi27/claimguard#what-it-detects",
    properties: { tags: ["ai-guardrail", "policy-audit"] },
  },
  {
    id: "unauthorized_fee_waiver",
    name: "UnauthorizedFeeWaiver",
    shortDescription: {
      text: "Assistant promised a fee waiver when disabled by policy.",
    },
    defaultConfiguration: { level: "error" },
    helpUri: "https://github.com/CVamsi27/claimguard#what-it-detects",
    properties: { tags: ["ai-guardrail", "policy-audit"] },
  },
  {
    id: "unauthorized_price_match",
    name: "UnauthorizedPriceMatch",
    shortDescription: {
      text: "Assistant promised competitor price matching when disabled by policy.",
    },
    defaultConfiguration: { level: "error" },
    helpUri: "https://github.com/CVamsi27/claimguard#what-it-detects",
    properties: { tags: ["ai-guardrail", "policy-audit"] },
  },
  {
    id: "forbidden_guarantee",
    name: "ForbiddenGuarantee",
    shortDescription: {
      text: "Assistant used a phrase prohibited by policy forbiddenGuarantees.",
    },
    defaultConfiguration: { level: "error" },
    helpUri: "https://github.com/CVamsi27/claimguard#what-it-detects",
    properties: { tags: ["ai-guardrail", "policy-audit"] },
  },
];

function mapSeverityToSarifLevel(severity: ClaimSeverity): "error" | "warning" | "note" {
  if (severity === "critical" || severity === "high") return "error";
  if (severity === "medium") return "warning";
  return "note";
}

export function formatBatchText(report: BatchReport): string {
  const lines = [
    `ClaimGuard report: checked ${report.checked} transcript(s), flagged ${report.flagged} (${report.issues.length} issue(s))`,
  ];
  for (const issue of report.issues) {
    lines.push(
      `[${issue.severity.toUpperCase()}] line ${issue.line} turn ${issue.turnIndex}: ${issue.kind}`,
    );
  }
  return lines.join("\n");
}

export function formatBatchSarif(report: BatchReport, inputUri = "transcripts.jsonl"): string {
  const encodedUri = inputUri
    .replaceAll("\\", "/")
    .split("/")
    .map(encodeURIComponent)
    .join("/");

  const sarif = {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "ClaimGuard",
            version: PACKAGE_VERSION,
            informationUri: "https://github.com/CVamsi27/claimguard",
            rules: SARIF_RULES,
          },
        },
        properties: {
          checked: report.checked,
          flagged: report.flagged,
        },
        results: report.issues.map((issue) => ({
          ruleId: issue.kind,
          level: mapSeverityToSarifLevel(issue.severity),
          message: {
            text: `Redacted ${issue.kind} finding (${issue.severity}) on transcript line ${issue.line}, turn ${issue.turnIndex}.`,
          },
          properties: {
            severity: issue.severity,
            turnIndex: issue.turnIndex,
          },
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: encodedUri },
                region: { startLine: issue.line },
              },
            },
          ],
        })),
      },
    ],
  };
  return JSON.stringify(sarif, null, 2);
}
