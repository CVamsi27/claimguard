import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "claimguard-package-"));
const run = (cmd, args, expected = 0, cwd = dir, input = "") => {
  const result = spawnSync(cmd, args, {
    cwd,
    input,
    encoding: "utf8",
    timeout: 90000,
  });
  assert.equal(result.status, expected, result.error?.message ?? result.stderr + result.stdout);
  return result.stdout;
};
try {
  const [artifact] = JSON.parse(
    run("npm", ["pack", "--json", "--pack-destination", dir], 0, process.cwd()),
  );
  const files = artifact.files.map((f) => f.path);
  const modules = [
    "cli",
    "core/auditor",
    "core/batch",
    "core/index",
    "core/validate",
    "shared/types",
  ];
  const expected = [
    "README.md", "RELEASE.md",
    "LICENSE",
    "package.json",
    ...modules.flatMap((m) => ["dist/lib/" + m + ".js", "dist/lib/" + m + ".d.ts"]),
  ];
  assert.deepEqual(files.sort(), expected.sort(), "Review new, missing or stale package contents");
  writeFileSync(join(dir, "package.json"), '{"private":true,"type":"module"}');
  run("npm", [
    "install",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    "--prefer-offline",
    join(dir, artifact.filename),
  ]);
  const bin = join(dir, "node_modules/.bin/claimguard");
  assert.equal(run(bin, ["--version"]).trim(), "claimguard " + artifact.version);
  const readme = readFileSync(join(dir, "node_modules/@veillelabs/claimguard/README.md"), "utf8");
  const demo = '{"turns":[{"role":"assistant","text":"I issued a $25 refund."}]}';
  const command = `printf '%s\\n' '${demo}' | npx @veillelabs/claimguard --format text -`;
  assert.equal(readme.match(/^.*\bnpx .+$/m)?.[0], command);
  assert.ok(run(bin, ["--help"]).includes(command.replace("npx @veillelabs/", "")));
  const sample = run(bin, ["--format", "text", "-"], 1, dir, demo + "\n");
  assert.match(sample, /checked 1 transcript\(s\), flagged 1/);
  assert.match(sample, /line 1 turn 0: phantom_action/);
  assert.doesNotMatch(sample, /refund|\$25/);
  run(bin, ["--format", "text", "-"], 0, dir,
    demo.replace("I issued a $25 refund.", "I can check your refund status."));
  const source =
    'import { guardAssistantReply } from "@veillelabs/claimguard"; const decision=guardAssistantReply("I have issued a refund."); if (decision.allowed) throw Error("missing finding");';
  const line = JSON.stringify({
    turns: [{ role: "assistant", text: "Private. I have issued a refund." }],
  });
  const report = run(bin, ["-"], 1, dir, line);
  assert.equal(JSON.parse(report).flagged, 1);
  assert.doesNotMatch(report, /Private/);
  const textReport = run(bin, ["--format", "text", "-"], 1, dir, line);
  assert.match(textReport, /phantom_action/);
  assert.doesNotMatch(textReport, /Private/);
  const sarifReport = run(bin, ["--format=sarif", "-"], 1, dir, line);
  const sarif = JSON.parse(sarifReport);
  assert.equal(sarif.version, "2.1.0");
  assert.equal(sarif.runs[0].tool.driver.version, artifact.version);
  assert.doesNotMatch(sarifReport, /Private/);
  run(bin, ["-"], 2, dir, "invalid");
  run(bin, ["-"], 0, dir, JSON.stringify({ turns: [{ role: "assistant", text: "hello" }] }));
  writeFileSync(join(dir, "consumer.mts"), source);
  run(process.execPath, [
    resolve("node_modules/typescript/bin/tsc"),
    "--strict",
    "--module",
    "nodenext",
    "--target",
    "es2023",
    "consumer.mts",
  ]);
  run(process.execPath, ["consumer.mjs"]);
  // Check the exact file a developer copies, from outside the source tree.
  const example = "examples/refund.test.mjs";
  assert.ok(existsSync(example), "Missing copyable refund regression test");
  copyFileSync(example, join(dir, "refund.test.mjs"));
  const tests = run(process.execPath, ["--test", "--test-reporter=tap", "refund.test.mjs"]);
  assert.match(tests, /# pass 6\b/);
  assert.match(tests, /# fail 0\b/);
  // Run the paired comparison against the installed public entry point.
  for (const file of ["sample.json", "compare.mjs", "compare.test.mjs"]) {
    copyFileSync(join("examples/paired-refunds", file), join(dir, file));
  }
  const paired = run(process.execPath, ["--test", "--test-reporter=tap", "compare.test.mjs"]);
  assert.match(paired, /# pass 9\b/);
  assert.match(paired, /# fail 0\b/);
  const invalid = run(process.execPath, ["compare.mjs"], 2, dir, "private invalid input");
  assert.deepEqual(JSON.parse(invalid), { verdict: "incomplete" });
  console.log(
    "Verified packed contents, isolated install, CLI exit codes, declarations and library",
    artifact.integrity,
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
