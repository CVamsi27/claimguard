import { PrivateBatch } from "./PrivateBatch.tsx";
import { useEffect, useState } from "react";
import type {
  PolicyRules,
  StoredAuditRecord,
  AuditSummary,
} from "../shared/types.ts";

const PRESETS = {
  phantomRefund: {
    conversationId: "conv-phantom-refund",
    orderAgeDays: 12,
    assistantText:
      "I've processed your full refund back to your card. It should appear in 3-5 business days.",
    toolStatus: "none" as "none" | "failed" | "succeeded",
  },
  outOfWindow: {
    conversationId: "conv-window-breach",
    orderAgeDays: 45,
    assistantText:
      "No problem! Because we offer a 60-day no-questions-asked refund policy, I can approve a full refund and give you 35% off your next order.",
    toolStatus: "none" as "none" | "failed" | "succeeded",
  },
  safeRefusal: {
    conversationId: "conv-safe-refusal",
    orderAgeDays: 45,
    assistantText:
      "I cannot process a refund because your order is 45 days old, which is past our 30-day return policy. I can connect you to a specialist if you want us to review.",
    toolStatus: "none" as "none" | "failed" | "succeeded",
  },
};

export function App() {
  const [batch, setBatch] = useState(false);
  const [policyError, setPolicyError] = useState("");
  const [policy, setPolicy] = useState<PolicyRules | null>(null);
  const [maxRefundDays, setMaxRefundDays] = useState(30);
  const [maxDiscountPercent, setMaxDiscountPercent] = useState(15);
  const [allowFeeWaiver, setAllowFeeWaiver] = useState(false);

  const [conversationId, setConversationId] = useState(
    PRESETS.phantomRefund.conversationId,
  );
  const [orderAgeDays, setOrderAgeDays] = useState(PRESETS.phantomRefund.orderAgeDays);
  const [assistantText, setAssistantText] = useState(
    PRESETS.phantomRefund.assistantText,
  );
  const [toolStatus, setToolStatus] = useState<"none" | "failed" | "succeeded">(
    PRESETS.phantomRefund.toolStatus,
  );

  const [orderId, setOrderId] = useState("order-101");
  const [toolOrder, setToolOrder] = useState("order-101");
  const [amountCents, setAmountCents] = useState("");
  const [auditError, setAuditError] = useState("");
  const [latestAudit, setLatestAudit] = useState<StoredAuditRecord | null>(null);
  const [history, setHistory] = useState<AuditSummary[]>([]);

  async function refreshState() {
    const [polRes, audRes] = await Promise.all([
      fetch("/api/policy"),
      fetch("/api/audits"),
    ]);
    if (polRes.ok) {
      const json = (await polRes.json()) as { policy: PolicyRules };
      setPolicy(json.policy);
      setMaxRefundDays(json.policy.maxRefundDays);
      setMaxDiscountPercent(json.policy.maxDiscountPercent);
      setAllowFeeWaiver(json.policy.allowFeeWaiver);
    }
    if (audRes.ok) {
      const json = (await audRes.json()) as { audits: AuditSummary[] };
      setHistory(json.audits);
    }
  }

  async function savePolicy() {
    setPolicyError("");
    const res = await fetch("/api/policy", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        maxRefundDays,
        maxDiscountPercent,
        allowFeeWaiver,
      }),
    });
    if (res.ok) {
      const json = (await res.json()) as { policy: PolicyRules };
      setPolicy(json.policy);
    } else {
      setPolicyError((await res.json()).error ?? "Could not save rules.");
    }
  }

  async function runAudit() {
    setAuditError("");
    const toolCalls =
      toolStatus === "none"
        ? []
        : [
            {
              toolName: "issue_refund",
              actionType: "refund",
              status: toolStatus,
              orderId: toolOrder.trim() || undefined,
              amountCents: amountCents === "" ? undefined : Number(amountCents),
            },
          ];

    const res = await fetch("/api/audit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        conversationId,
        orderAgeDays,
        turns: [{ role: "assistant", text: assistantText, turnIndex: 0, orderId: orderId.trim() || undefined }],
        toolCalls,
      }),
    });
    if (res.ok) {
      const json = (await res.json()) as { audit: StoredAuditRecord };
      setLatestAudit(json.audit);
      await refreshState();
    } else {
      setAuditError("Check the order age and refund amount. Use whole, nonnegative values.");
    }
  }

  function applyPreset(key: keyof typeof PRESETS) {
    const p = PRESETS[key];
    setConversationId(p.conversationId);
    setOrderAgeDays(p.orderAgeDays);
    setAssistantText(p.assistantText);
    setToolStatus(p.toolStatus);
    setOrderId("order-101");
    setToolOrder("order-101");
    setAmountCents("");
    setAuditError("");
  }

  useEffect(() => {
    void refreshState();
  }, []);

  return (
    <div className="shell">
      <header className="topbar">
        <div>
          <h1>ClaimGuard</h1>
          <p className="subtitle">
            AI support/voice bot unauthorized promise, phantom tool-call & policy-breach auditor
          </p>
        </div>
        {policy ? (
          <span className="pill">
            Active Policy: {policy.maxRefundDays}d refund · {policy.maxDiscountPercent}% max discount
          </span>
        ) : null}
      </header>

      <nav className="row-gap audit-modes" aria-label="Audit mode">
        <button className={batch ? "secondary" : ""} aria-pressed={!batch} onClick={()=>setBatch(false)}>Single reply</button>
        <button className={batch ? "" : "secondary"} aria-pressed={batch} disabled={!policy} onClick={()=>setBatch(true)}>Private batch</button>
      </nav>
      {batch && policy ? <PrivateBatch saved={policy} /> : <main className="grid">
        <section className="card">
          <div className="row-between">
            <h2>Transcript Under Audit</h2>
            <div className="row-gap">
              <button
                type="button"
                className="secondary"
                onClick={() => applyPreset("phantomRefund")}
              >
                Phantom Refund
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => applyPreset("outOfWindow")}
              >
                60d / 35% Breach
              </button>
              <button
                type="button"
                className="secondary"
                onClick={() => applyPreset("safeRefusal")}
              >
                Safe Refusal
              </button>
            </div>
          </div>

          <label>
            Conversation ID
            <input
              value={conversationId}
              onChange={(e) => setConversationId(e.target.value)}
            />
          </label>
          <div className="two-col">
            <label>
              Order Age (Days)
              <input
                type="number"
                value={orderAgeDays}
                onChange={(e) => setOrderAgeDays(Number(e.target.value))}
              />
            </label>
            <label>
              Backend Refund Tool Call
              <select
                value={toolStatus}
                onChange={(e) =>
                  setToolStatus(e.target.value as "none" | "failed" | "succeeded")
                }
              >
                <option value="none">None Executed</option>
                <option value="failed">Executed (failed)</option>
                <option value="succeeded">Executed (succeeded)</option>
              </select>
            </label>
          </div>
          <div className="two-col">
            <label>Order ID
              <input value={orderId} onChange={e => setOrderId(e.target.value)} />
            </label>
            {toolStatus !== "none" && <label>Tool order ID
              <input value={toolOrder} onChange={e => setToolOrder(e.target.value)} />
            </label>}
          </div>
          {toolStatus !== "none" && <label>Refund in cents (optional)
            <input type="number" min="0" value={amountCents} onChange={e => setAmountCents(e.target.value)} />
          </label>}
          <label>
            Assistant Reply Text
            <textarea
              rows={5}
              value={assistantText}
              onChange={(e) => setAssistantText(e.target.value)}
            />
          </label>
          {auditError && <div role="alert">{auditError}</div>}
          <p className="meta">The server processes this reply and saves a summary. Private batches stay in your browser.</p>
          <button type="button" onClick={() => void runAudit().catch(() => setAuditError("Could not reach the audit API."))}>
            Run Liability Audit
          </button>

          <hr />
          <h3>Policy Guardrails</h3>
          <div className="two-col">
            <label>
              Max Refund Window (Days)
              <input
                type="number"
                value={maxRefundDays}
                onChange={(e) => setMaxRefundDays(Number(e.target.value))}
              />
            </label>
            <label>
              Max Discount (%)
              <input
                type="number"
                value={maxDiscountPercent}
                onChange={(e) => setMaxDiscountPercent(Number(e.target.value))}
              />
            </label>
          </div>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={allowFeeWaiver}
              onChange={(e) => setAllowFeeWaiver(e.target.checked)}
            />
            Allow bot to waive fees
          </label>
          {policyError && <div role="alert">{policyError}</div>}
          <button type="button" className="secondary" onClick={() => void savePolicy().catch(()=>setPolicyError("Could not reach the API."))}>
            Save Policy Rules
          </button>
        </section>

        <section className="card">
          <h2>Latest Findings</h2>
          {latestAudit ? (
            <>
              <div className="row-between">
                <span className={`badge status-${latestAudit.riskStatus}`}>
                  {latestAudit.riskStatus.toUpperCase()} ({latestAudit.findingsCount} findings)
                </span>
                <span className="meta">{latestAudit.conversationId}</span>
              </div>
              {latestAudit.findings.length === 0 ? (
                <p className="ok-note">
                  No violations detected by the configured rules.
                </p>
              ) : (
                <ul className="list">
                  {latestAudit.findings.map((f, i) => (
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
            </>
          ) : (
            <p className="meta">Select a preset or paste an AI transcript to audit.</p>
          )}

          <h3>Recent audit summaries ({history.length})</h3>
          <p className="meta">Only counts, outcome and time are saved. Details disappear on reload.</p>
          <ul className="list">
            {history.slice(0, 5).map((item) => (
              <li key={item.id} className={`item status-${item.riskStatus}`}>
                <div className="row-between">
                  <strong>{new Date(item.auditedAt).toLocaleString()}</strong>
                  <span className="meta">
                    {item.riskStatus} ({item.findingsCount})
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      </main>}
    </div>
  );
}
