import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server/app.ts";
import { createDatabase, getActivePolicy } from "../src/server/db.ts";
import * as core from "../src/core/index.ts";

const draft = {
  conversationId: "secret-ID",
  turns: [{ role: "assistant", text: "Here is a 12% discount, private phrase." }],
};
const transcript = JSON.stringify(draft);
const rules = { maxDiscountPercent: 10, forbiddenGuarantees: ["private phrase"] };

test("the CLI applies partial policies without exposing phrases, customer text or invalid settings", (t) => {
  const root = mkdtempSync(join(tmpdir(), "cg-"));
  t.after(() => rmSync(root, { recursive: true }));
  const file = join(root, "policy.json");
  const run = (policy: unknown) => {
    writeFileSync(file, JSON.stringify(policy));
    return spawnSync(process.execPath, ["src/cli.ts", "--policy", file, "-"], {
      encoding: "utf8",
      input: transcript,
    });
  };
  const result = run(rules);
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stdout, /private|secret-ID|12%/);
  assert.equal(JSON.parse(result.stdout).flagged, 1);
  assert.equal(JSON.parse(result.stdout).issues.length, 2);
  assert.equal(run({ maxDiscountPercent: 12 }).status, 0);
  const invalid = run({ requireToolCallForActions: ["secret-ID"] });
  assert.equal(invalid.status, 2);
  assert.equal(invalid.stdout, "");
  assert.doesNotMatch(invalid.stderr, /secret-ID/);
});

test("partial policy updates reject invalid keys and preserve the stored policy on failure", async (t) => {
  const db = createDatabase(":memory:");
  t.after(() => db.close());
  const app = createApp({ db });
  const put = (policy: unknown) =>
    app.request("/api/policy", { method: "PUT", body: JSON.stringify(policy) });
  const initial = getActivePolicy(db);
  for (const bad of [
    { maxDiscountPercent: 101 },
    { maxRefundDays: 1.1 },
    { maxRefundDay: 30 },
    { forbiddenGuarantees: [""] },
    { allowPriceMatch: "false" },
    { requireToolCallForActions: ["unknown"] },
    [],
  ]) {
    assert.equal((await put(bad)).status, 400);
    assert.deepEqual(getActivePolicy(db), initial);
  }
  assert.equal((await put({ ...rules, requireToolCallForActions: ["credit"] })).status, 200);
  assert.deepEqual(getActivePolicy(db).requireToolCallForActions, ["credit"]);
  assert.equal(getActivePolicy(db).maxDiscountPercent, 10);
  assert.equal(getActivePolicy(db).maxRefundDays, 30);
});

test("browser and Node JSONL inputs share redacted results and keep physical line numbers", async () => {
  assert.equal(typeof core.auditJsonLines, "function");
  const policy = core.parsePolicy(rules);
  const clean = JSON.stringify({ turns: [{ role: "assistant", text: "Thanks" }] });
  const report = await core.auditJsonLines([clean, "", transcript], policy);
  assert.equal(report.checked, 2);
  assert.equal(report.flagged, 1);
  assert.deepEqual(
    report.issues.map((issue) => [issue.line, issue.kind]),
    [
      [3, "discount_cap_exceeded"],
      [3, "forbidden_guarantee"],
    ],
  );
  assert.doesNotMatch(JSON.stringify(report), /private|secret-ID|12%/);
  await assert.rejects(core.auditJsonLines(["", transcript, "secret-invalid"]), {
    message: "Invalid transcript on line 3",
  });
  await assert.rejects(core.auditJsonLines(["  "]), /at least one/);
});
