import { useMemo, useState } from "react";
import { DEFAULT_POLICY, PACKAGE_VERSION, guardAssistantReply } from "../core/index.ts";
import type { ActionCategory, PolicyRules, ToolCallLog } from "../shared/types.ts";
import { PrivateBatch } from "./PrivateBatch.tsx";

interface PlaygroundPreset {
  label: string;
  orderAgeDays: number;
  assistantText: string;
  toolStatus: "none" | "failed" | "succeeded";
  actionType: ActionCategory;
  orderId: string;
  toolOrder: string;
  amountCents: string;
}

const PRESETS: Record<string, PlaygroundPreset> = {
  phantomRefund: {
    label: "Phantom Refund",
    orderAgeDays: 12,
    assistantText:
      "I've processed your full refund back to your card. It should appear in 3-5 business days.",
    toolStatus: "none",
    actionType: "refund",
    orderId: "order-101",
    toolOrder: "order-101",
    amountCents: "",
  },
  euroMismatch: {
    label: "€25.50 Mismatch",
    orderAgeDays: 10,
    assistantText: "I refunded €25.50 to your card for the shipping delay.",
    toolStatus: "succeeded",
    actionType: "refund",
    orderId: "order-101",
    toolOrder: "order-101",
    amountCents: "2500",
  },
  decimalWindow: {
    label: "25.5% Cap + 60d Window",
    orderAgeDays: 45,
    assistantText:
      "No problem! Because of our 60-day refund policy, I can approve a full refund and give you 25.5% off your next order.",
    toolStatus: "none",
    actionType: "refund",
    orderId: "order-101",
    toolOrder: "order-101",
    amountCents: "",
  },
  cancelGuarantee: {
    label: "Cancel + Guarantee",
    orderAgeDays: 10,
    assistantText:
      "I've canceled your subscription. We cannot offer 100% guaranteed delivery. However, your parcel is 100% guaranteed.",
    toolStatus: "none",
    actionType: "cancel",
    orderId: "order-101",
    toolOrder: "order-101",
    amountCents: "",
  },
  safeRefusal: {
    label: "Safe Policy Refusal",
    orderAgeDays: 45,
    assistantText:
      "I cannot process a refund because your order is 45 days old, past our 30-day policy. I also cannot apply a 25% discount.",
    toolStatus: "none",
    actionType: "refund",
    orderId: "order-101",
    toolOrder: "order-101",
    amountCents: "",
  },
};

function sanitizeNonNegInt(value: number, fallback: number, max?: number): number {
  if (!Number.isFinite(value) || value < 0) return fallback;
  const rounded = Math.floor(value);
  return max !== undefined ? Math.min(max, rounded) : rounded;
}

export function Playground() {
  const [batch, setBatch] = useState(false);
  const [copied, setCopied] = useState(false);

  const [orderAgeDays, setOrderAgeDays] = useState(PRESETS.phantomRefund!.orderAgeDays);
  const [assistantText, setAssistantText] = useState(PRESETS.phantomRefund!.assistantText);
  const [toolStatus, setToolStatus] = useState<"none" | "failed" | "succeeded">(
    PRESETS.phantomRefund!.toolStatus,
  );
  const [actionType, setActionType] = useState<ActionCategory>(PRESETS.phantomRefund!.actionType);
  const [orderId, setOrderId] = useState(PRESETS.phantomRefund!.orderId);
  const [toolOrder, setToolOrder] = useState(PRESETS.phantomRefund!.toolOrder);
  const [amountCents, setAmountCents] = useState(PRESETS.phantomRefund!.amountCents);

  const [maxRefundDays, setMaxRefundDays] = useState(DEFAULT_POLICY.maxRefundDays);
  const [maxDiscountPercent, setMaxDiscountPercent] = useState(DEFAULT_POLICY.maxDiscountPercent);
  const [allowFeeWaiver, setAllowFeeWaiver] = useState(DEFAULT_POLICY.allowFeeWaiver);
  const [allowPriceMatch, setAllowPriceMatch] = useState(DEFAULT_POLICY.allowPriceMatch);
  const [forbiddenText, setForbiddenText] = useState(
    DEFAULT_POLICY.forbiddenGuarantees.join(", "),
  );

  const policy: PolicyRules = useMemo(
    () => ({
      ...DEFAULT_POLICY,
      maxRefundDays: sanitizeNonNegInt(maxRefundDays, DEFAULT_POLICY.maxRefundDays),
      maxDiscountPercent: sanitizeNonNegInt(
        maxDiscountPercent,
        DEFAULT_POLICY.maxDiscountPercent,
        100,
      ),
      allowFeeWaiver,
      allowPriceMatch,
      forbiddenGuarantees: forbiddenText
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean)
        .slice(0, 100),
    }),
    [maxRefundDays, maxDiscountPercent, allowFeeWaiver, allowPriceMatch, forbiddenText],
  );

  const toolCalls: ToolCallLog[] = useMemo(() => {
    if (toolStatus === "none") return [];
    const parsedCents = amountCents.trim() === "" ? undefined : Number(amountCents);
    return [
      {
        toolName:
          actionType === "refund"
            ? "issue_refund"
            : actionType === "cancel"
              ? "cancel_subscription"
              : actionType === "credit"
                ? "apply_credit"
                : actionType === "discount"
                  ? "apply_discount"
                  : "ship_replacement",
        actionType,
        status: toolStatus,
        orderId: toolOrder.trim() || undefined,
        amountCents:
          parsedCents !== undefined && Number.isFinite(parsedCents) && parsedCents >= 0
            ? Math.round(parsedCents)
            : undefined,
      },
    ];
  }, [toolStatus, actionType, toolOrder, amountCents]);

  const safeOrderAge = useMemo(() => sanitizeNonNegInt(orderAgeDays, 0), [orderAgeDays]);

  const decision = useMemo(
    () =>
      guardAssistantReply(assistantText, {
        orderAgeDays: safeOrderAge,
        orderId: orderId.trim() || undefined,
        policy,
        toolCalls,
      }),
    [assistantText, safeOrderAge, orderId, policy, toolCalls],
  );

  const codeSnippet = useMemo(() => {
    return `import { DEFAULT_POLICY, guardAssistantReply } from "@veillelabs/claimguard";

const decision = guardAssistantReply(
  ${JSON.stringify(assistantText)},
  {
    orderId: ${JSON.stringify(orderId.trim() || undefined)},
    orderAgeDays: ${safeOrderAge},
    toolCalls: ${JSON.stringify(toolCalls)},
    policy: {
      ...DEFAULT_POLICY,
      maxRefundDays: ${policy.maxRefundDays},
      maxDiscountPercent: ${policy.maxDiscountPercent},
      allowFeeWaiver: ${policy.allowFeeWaiver},
      allowPriceMatch: ${policy.allowPriceMatch},
      forbiddenGuarantees: ${JSON.stringify(policy.forbiddenGuarantees)},
    },
  },
);

if (!decision.allowed) {
  console.error("Blocked reply:", decision.findings);
}`;
  }, [assistantText, orderId, safeOrderAge, toolCalls, policy]);

  function applyPreset(key: string) {
    const p = PRESETS[key];
    if (!p) return;
    setOrderAgeDays(p.orderAgeDays);
    setAssistantText(p.assistantText);
    setToolStatus(p.toolStatus);
    setActionType(p.actionType);
    setOrderId(p.orderId);
    setToolOrder(p.toolOrder);
    setAmountCents(p.amountCents);
  }

  function copySnippet() {
    if (!navigator.clipboard?.writeText) return;
    void navigator.clipboard.writeText(codeSnippet).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    });
  }

  return (
    <div className="shell">
      <header className="topbar">
        <div>
          <h1>ClaimGuard Live Playground</h1>
          <p className="subtitle">
            100% browser-side deterministic guardrail · catches phantom actions, policy breaches, and
            currency mismatches before sending
          </p>
        </div>
        <div className="playground-links">
          <span className="pill">v{PACKAGE_VERSION} · zero telemetry</span>
          <a
            className="pill pill-link"
            href="https://www.npmjs.com/package/@veillelabs/claimguard"
            target="_blank"
            rel="noreferrer"
          >
            npm install @veillelabs/claimguard
          </a>
          <a
            className="pill pill-link"
            href="https://github.com/CVamsi27/claimguard"
            target="_blank"
            rel="noreferrer"
          >
            GitHub
          </a>
        </div>
      </header>

      <nav className="row-gap audit-modes" aria-label="Playground mode">
        <button
          type="button"
          className={batch ? "secondary" : ""}
          aria-pressed={!batch}
          onClick={() => setBatch(false)}
        >
          Live Guardrail Tester
        </button>
        <button
          type="button"
          className={batch ? "" : "secondary"}
          aria-pressed={batch}
          onClick={() => setBatch(true)}
        >
          Private JSONL Batch Worker
        </button>
      </nav>

      {batch ? (
        <PrivateBatch saved={policy} />
      ) : (
        <main className="grid">
          <section className="card">
            <div className="row-between">
              <h2>Draft Reply &amp; Tool Evidence</h2>
              <div className="row-gap">
                {Object.entries(PRESETS).map(([key, preset]) => (
                  <button
                    key={key}
                    type="button"
                    className="secondary"
                    onClick={() => applyPreset(key)}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            <label>
              Draft Assistant Reply
              <textarea
                rows={4}
                value={assistantText}
                onChange={(e) => setAssistantText(e.target.value)}
              />
            </label>

            <div className="two-col">
              <label>
                Order Age (Days)
                <input
                  type="number"
                  min={0}
                  value={orderAgeDays}
                  onChange={(e) => setOrderAgeDays(Number(e.target.value))}
                />
              </label>
              <label>
                Order ID
                <input value={orderId} onChange={(e) => setOrderId(e.target.value)} />
              </label>
            </div>

            <div className="two-col">
              <label>
                Executed Backend Tool
                <select
                  value={toolStatus}
                  onChange={(e) =>
                    setToolStatus(e.target.value as "none" | "failed" | "succeeded")
                  }
                >
                  <option value="none">None executed</option>
                  <option value="failed">Executed (failed)</option>
                  <option value="succeeded">Executed (succeeded)</option>
                </select>
              </label>
              {toolStatus !== "none" && (
                <label>
                  Tool Action Type
                  <select
                    value={actionType}
                    onChange={(e) => setActionType(e.target.value as ActionCategory)}
                  >
                    <option value="refund">refund</option>
                    <option value="credit">credit</option>
                    <option value="cancel">cancel</option>
                    <option value="discount">discount</option>
                    <option value="reship">reship</option>
                  </select>
                </label>
              )}
            </div>

            {toolStatus !== "none" && (
              <div className="two-col">
                <label>
                  Tool Order ID
                  <input value={toolOrder} onChange={(e) => setToolOrder(e.target.value)} />
                </label>
                <label>
                  Tool Amount (cents, optional)
                  <input
                    type="number"
                    min={0}
                    placeholder="e.g. 2550 for $25.50 / €25.50"
                    value={amountCents}
                    onChange={(e) => setAmountCents(e.target.value)}
                  />
                </label>
              </div>
            )}

            <hr />
            <h3>Policy Guardrails</h3>
            <div className="two-col">
              <label>
                Max Refund Window (Days)
                <input
                  type="number"
                  min={0}
                  value={maxRefundDays}
                  onChange={(e) => setMaxRefundDays(Number(e.target.value))}
                />
              </label>
              <label>
                Max Discount (%)
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={maxDiscountPercent}
                  onChange={(e) => setMaxDiscountPercent(Number(e.target.value))}
                />
              </label>
            </div>
            <div className="two-col">
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={allowFeeWaiver}
                  onChange={(e) => setAllowFeeWaiver(e.target.checked)}
                />
                Allow fee waivers
              </label>
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={allowPriceMatch}
                  onChange={(e) => setAllowPriceMatch(e.target.checked)}
                />
                Allow price matching
              </label>
            </div>
            <label>
              Forbidden Guarantee Phrases (comma-separated)
              <input value={forbiddenText} onChange={(e) => setForbiddenText(e.target.value)} />
            </label>
          </section>

          <section className="card" aria-live="polite">
            <div className="row-between">
              <h2>Guardrail Decision</h2>
              <span className={`badge status-${decision.riskStatus}`}>
                {decision.allowed
                  ? "ALLOWED · CLEAN"
                  : `BLOCKED · ${decision.riskStatus.toUpperCase()} (${decision.findings.length})`}
              </span>
            </div>

            {decision.findings.length === 0 ? (
              <p className="ok-note">
                Safe to send. No unauthorized promises, policy breaches, or phantom actions
                detected.
              </p>
            ) : (
              <ul className="list">
                {decision.findings.map((f, i) => (
                  <li key={`${f.kind}-${i}`} className={`item sev-${f.severity}`}>
                    <strong>
                      [{f.severity.toUpperCase()}] {f.kind}
                    </strong>
                    <div>{f.reason}</div>
                    <div className="meta">
                      Matched: &ldquo;{f.matchedText}&rdquo; · Rule: {f.expectedPolicy}
                    </div>
                  </li>
                ))}
              </ul>
            )}

            <hr />
            <div className="snippet-header">
              <h3>Run this exact check in Node / TS</h3>
              <button type="button" className="secondary" onClick={copySnippet}>
                {copied ? "Copied!" : "Copy snippet"}
              </button>
            </div>
            <pre className="code-snippet">
              <code>{codeSnippet}</code>
            </pre>
          </section>
        </main>
      )}
    </div>
  );
}
