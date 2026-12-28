import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

test("missing transcripts explain stdin without printing the private filename", () => {
  const run = spawnSync(process.execPath, ["src/cli.ts", "private-order-id.jsonl"], {
    encoding: "utf8", timeout: 10000,
  });
  assert.ifError(run.error);
  assert.equal(run.status, 2);
  assert.equal(run.stdout, "");
  assert.match(run.stderr, /use - for stdin/i);
  assert.doesNotMatch(run.stderr, /private-order-id/);
});

test("help includes a ready-to-pipe JSONL example with the expected outcome", () => {
  const help = spawnSync(process.execPath, ["src/cli.ts", "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /claimguard --format text -/);
  assert.match(help.stdout, /exit 1/i);
});

test("expected transcript count catches truncated batches before emitting a report", () => {
  const row = '{"turns":[{"role":"assistant","text":"privateMarker"}]}\n';
  const run = (...args: string[]) => spawnSync(process.execPath, ["src/cli.ts", ...args, "-"], {
    input: "\n" + row + "\n", encoding: "utf8",
  });
  assert.equal(run("--expect-count=1").status, 0);
  const short = run("--expect-count", "2", "--format", "sarif");
  assert.equal(short.status, 2);
  assert.equal(short.stdout, "");
  assert.match(short.stderr, /Expected 2 transcripts, checked 1/);
  assert.doesNotMatch(short.stderr, /privateMarker/);
  for (const value of ["0", "1e0", "-1", "1.5", "", "9007199254740992"]) {
    assert.equal(run("--expect-count=" + value).status, 2);
  }
  assert.equal(run("--expect-count=1", "--expect-count=1").status, 2);
});
