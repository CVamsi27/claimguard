import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/server/app.ts";
import {
  createDatabase,
  listAuditRuns,
  scrubHistoricalTranscripts,
} from "../src/server/db.ts";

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

test("scrubHistoricalTranscripts and scrub CLI physically remove legacy raw transcript bytes while keeping summaries", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "claimguard-scrub-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, "legacy.db");

  const secret = "SECRET_LEGACY_TRANSCRIPT_TOKEN_98765";
  const db = createDatabase(dbPath);
  const app = createApp({ db });

  const createRes = await app.request("/api/audit", {
    method: "POST",
    body: JSON.stringify({
      conversationId: "legacy-conv",
      turns: [{ role: "assistant", text: `Hello ${secret}. I've issued a refund.` }],
    }),
  });
  assert.equal(createRes.status, 201);
  const { audit } = (await createRes.json()) as {
    audit: { id: string; findings: unknown[] };
  };

  db.prepare(
    "UPDATE audit_runs SET conversation_id = ?, input_json = ?, findings_json = ? WHERE id = ?",
  ).run(
    `conv-${secret}`,
    JSON.stringify({ secret }),
    JSON.stringify(audit.findings),
    audit.id,
  );
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  assert.equal(readFileSync(dbPath).includes(secret), true);

  const firstScrub = scrubHistoricalTranscripts(db);
  assert.equal(firstScrub.scrubbedRows, 1);
  assert.equal(readFileSync(dbPath).includes(secret), false);
  if (existsSync(dbPath + "-wal")) {
    assert.equal(readFileSync(dbPath + "-wal").includes(secret), false);
  }

  const summaries = listAuditRuns(db);
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0]?.findingsCount, 1);
  assert.equal(summaries[0]?.riskStatus, "violation");
  assert.equal(scrubHistoricalTranscripts(db).scrubbedRows, 0);

  // Also exercise standalone CLI script against a newly dirtied legacy row.
  const secretTwo = "SECRET_CLI_LEGACY_TRANSCRIPT_54321";
  db.prepare(
    "UPDATE audit_runs SET conversation_id = ?, input_json = ? WHERE id = ?",
  ).run(`conv-${secretTwo}`, JSON.stringify({ secretTwo }), audit.id);
  db.close();

  const cliResult = spawnSync(
    process.execPath,
    [resolve("scripts/scrub-historical-transcripts.mjs"), dbPath],
    { encoding: "utf8" },
  );
  assert.equal(cliResult.status, 0, cliResult.stderr);
  assert.match(cliResult.stdout, /Scrubbed 1 historical audit row\(s\)/);
  assert.doesNotMatch(cliResult.stdout, new RegExp(secretTwo));
  assert.equal(readFileSync(dbPath).includes(secretTwo), false);
  if (existsSync(dbPath + "-wal")) {
    assert.equal(readFileSync(dbPath + "-wal").includes(secretTwo), false);
  }
});
