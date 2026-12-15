import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/server/app.ts";
import { createDatabase } from "../src/server/db.ts";

test("only the immediate response contains matched text, history stores no transcript or customer IDs", async (t) => {
  const db = createDatabase(":memory:");
  t.after(() => db.close());
  const app = createApp({ db });
  const transcript = {
    conversationId: "private-id",
    turns: [
      {
        role: "assistant",
        text: "Private details. I've issued a $25 refund.",
        orderId: "private-order",
      },
    ],
  };
  const res = await app.request("/api/audit", {
    method: "POST",
    body: JSON.stringify(transcript),
  });
  assert.equal(res.status, 201);
  const data = await res.json();
  assert.match(data.audit.findings[0].matchedText, /refund/i);
  assert.ok(!("inputJson" in data.audit));
  const stored = JSON.stringify(db.prepare("SELECT * FROM audit_runs").all());
  assert.doesNotMatch(stored, /private|\$25|issued/i);
  // Older installations can have full raw transcripts in both columns.
  db.prepare("UPDATE audit_runs SET input_json=?,conversation_id=?,findings_json=?").run(
    JSON.stringify(transcript),
    "private-id",
    JSON.stringify(data.audit.findings),
  );
  const history = await (await app.request("/api/audits")).text();
  assert.doesNotMatch(history, /private|issued|inputJson|\$25/i);
  assert.equal(JSON.parse(history).audits[0].findingsCount, 1);
});
test("over-limit batch and unbounded policy lists are rejected before writes", async (t) => {
  const db = createDatabase(":memory:");
  t.after(() => db.close());
  const app = createApp({ db });
  const body = JSON.stringify({
    transcripts: Array(101).fill({
      turns: [{ role: "assistant", text: "hi" }],
    }),
  });
  assert.equal((await app.request("/api/audit", { method: "POST", body })).status, 400);
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit_runs").get()?.n, 0);
  assert.equal(
    (
      await app.request("/api/policy", {
        method: "PUT",
        body: JSON.stringify({ forbiddenGuarantees: Array(101).fill("test") }),
      })
    ).status,
    400,
  );
});
