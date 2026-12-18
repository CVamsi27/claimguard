import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

test("CLI --format text and --format=sarif emit redacted reports and reject invalid formats", (t) => {
  const root = mkdtempSync(join(tmpdir(), "cg-fmt-"));
  t.after(() => rmSync(root, { recursive: true }));
  const policyFile = join(root, "policy.json");
  writeFileSync(policyFile, JSON.stringify(rules));

  const textRes = spawnSync(
    process.execPath,
    ["src/cli.ts", "--policy", policyFile, "--format", "text", "-"],
    { encoding: "utf8", input: transcript },
  );
  assert.equal(textRes.status, 1);
  assert.match(textRes.stdout, /ClaimGuard report: checked 1 transcript\(s\), flagged 1 \(2 issue\(s\)\)/);
  assert.match(textRes.stdout, /discount_cap_exceeded/);
  assert.match(textRes.stdout, /forbidden_guarantee/);
  assert.doesNotMatch(textRes.stdout, /private|secret-ID|12%/);

  const sarifRes = spawnSync(
    process.execPath,
    ["src/cli.ts", `--policy=${policyFile}`, "--format=sarif", "-"],
    { encoding: "utf8", input: transcript },
  );
  assert.equal(sarifRes.status, 1);
  assert.doesNotMatch(sarifRes.stdout, /private|secret-ID|12%/);
  const sarif = JSON.parse(sarifRes.stdout) as {
    version: string;
    runs: Array<{
      tool: { driver: { name: string; version: string; rules: Array<{ id: string }> } };
      results: Array<{ ruleId: string; locations: Array<{ physicalLocation: { artifactLocation: { uri: string } } }> }>;
    }>;
  };
  assert.equal(sarif.version, "2.1.0");
  assert.equal(sarif.runs[0]?.tool.driver.name, "ClaimGuard");
  assert.equal(sarif.runs[0]?.tool.driver.version, JSON.parse(readFileSync("package.json", "utf8")).version);
  assert.equal(sarif.runs[0]?.tool.driver.rules.length, 6);
  assert.deepEqual(
    sarif.runs[0]?.results.map((r) => r.ruleId),
    ["discount_cap_exceeded", "forbidden_guarantee"],
  );
  assert.equal(
    sarif.runs[0]?.results[0]?.locations[0]?.physicalLocation.artifactLocation.uri,
    "stdin.jsonl",
  );

  const badFormat = spawnSync(process.execPath, ["src/cli.ts", "--format=xml", "-"], {
    encoding: "utf8",
    input: transcript,
  });
  assert.equal(badFormat.status, 2);
  assert.equal(badFormat.stdout, "");
});
