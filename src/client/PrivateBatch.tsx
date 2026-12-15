/// <reference types="vite/client" />
import { useEffect, useRef, useState } from "react";
import { BatchInputError, parsePolicy, type BatchReport, type PolicyRules } from "../core/index.ts";
import example from "../../examples/replies.jsonl?raw";

function download(name: string, contents: string) {
  const href = URL.createObjectURL(new Blob([contents], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = href;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}

export function PrivateBatch({ saved }: { saved: PolicyRules }) {
  const [custom, setCustom] = useState<PolicyRules | null>(null);
  const policy = custom ?? saved;
  const [report, setReport] = useState<BatchReport | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const worker = useRef<Worker | null>(null);

  function stop() {
    worker.current?.terminate();
    worker.current = null;
    setBusy(false);
  }

  useEffect(() => () => worker.current?.terminate(), []);

  async function loadPolicy(file: File) {
    setReport(null);
    setBusy(true);
    setError("");
    try {
      if (file.size > 65536) throw new BatchInputError("Choose a policy up to 64 KiB.");
      setCustom(parsePolicy(JSON.parse(await file.text())));
    } catch (err) {
      setError(
        err instanceof BatchInputError
          ? err.message
          : "Invalid JSON policy. Previous rules retained.",
      );
    } finally {
      setBusy(false);
    }
  }

  function run(file: File) {
    setError("");
    setReport(null);
    if (file.size > 10 * 1024 * 1024) {
      setError("Use the streaming CLI for files over 10 MiB.");
      return;
    }
    setBusy(true);
    const fail = () => {
      stop();
      setError("Could not start the local audit. Try the offline CLI.");
    };
    try {
      const task = new Worker(new URL("./batch.worker.ts", import.meta.url), { type: "module" });
      worker.current = task;
      task.onmessage = ({ data }: MessageEvent<{ report?: BatchReport; error?: string }>) => {
        if (worker.current !== task) return;
        stop();
        if (data.report) setReport(data.report);
        else setError(data.error ?? "The audit did not complete.");
      };
      task.onerror = fail;
      task.postMessage({ file, policy });
    } catch {
      fail();
    }
  }

  return (
    <main className="grid batch">
      <section className="card">
        <h2>Private batch audit</h2>
        <p>
          Files stay in this browser. This check runs in a local worker and leaves saved audit
          history unchanged.
        </p>
        <label>
          Transcript file · JSON Lines, up to 10 MiB
          <input
            type="file"
            accept=".jsonl,.ndjson,text/plain"
            disabled={busy}
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              if (file) run(file);
            }}
          />
        </label>
        <div className="row-gap">
          <button
            className="secondary"
            disabled={busy}
            onClick={() => run(new File([example], "example.jsonl"))}
          >
            Try two examples
          </button>
          {busy && worker.current && <button onClick={stop}>Cancel</button>}
        </div>
        <hr />
        <h3>{custom ? "Local policy" : "Saved policy"}</h3>
        <strong>{policy.name}</strong>
        <div className="meta">
          {policy.maxRefundDays} days for refunds · {policy.maxDiscountPercent}% discount cap
        </div>
        <label>
          Optional policy JSON
          <input
            type="file"
            accept=".json,application/json"
            disabled={busy}
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              if (file) void loadPolicy(file);
            }}
          />
        </label>
        <p className="meta">
          Policy files override built-in defaults for this batch only. Download the effective rules
          to reuse them in the CLI.
        </p>
        <div className="row-gap">
          <button
            disabled={busy}
            className="secondary"
            onClick={() => download("policy.json", JSON.stringify(policy, null, 2))}
          >
            Download policy
          </button>
          {custom && (
            <button
              disabled={busy}
              className="secondary"
              onClick={() => {
                setCustom(null);
                setError("");
                setReport(null);
              }}
            >
              Use saved policy
            </button>
          )}
        </div>
      </section>
      <section className="card" aria-live="polite">
        <h2>Redacted report</h2>
        {error && <p role="alert">{error}</p>}
        {busy ? (
          <p>Checking locally…</p>
        ) : report ? (
          <>
            <div className="batch-totals">
              <div>
                <strong>{report.checked}</strong> checked
              </div>
              <div>
                <strong>{report.flagged}</strong> flagged
              </div>
              <div>
                <strong>{report.issues.length}</strong> findings
              </div>
            </div>
            <div className="row-between">
              <button
                onClick={() => download("claim-report.json", JSON.stringify(report, null, 2))}
              >
                Download report
              </button>
              <button className="secondary" onClick={() => setReport(null)}>
                Clear results
              </button>
            </div>
            {!report.issues.length && (
              <p className="ok-note">No violations detected by these rules.</p>
            )}
            {report.issues.length > 50 && (
              <p className="meta">
                Showing the first 50 findings. The download includes all findings.
              </p>
            )}
            <ul className="list">
              {report.issues.slice(0, 50).map((item, i) => (
                <li key={i} className={"item sev-" + item.severity}>
                  <strong>{item.kind.replaceAll("_", " ")}</strong>
                  <div className="meta">
                    Line {item.line} · Turn {item.turnIndex} · {item.severity}
                  </div>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p>
            Choose a file or try the examples. Reports contain counts, line numbers, turn indexes,
            issue types and severity. Customer text and identifiers are excluded.
          </p>
        )}
      </section>
    </main>
  );
}
