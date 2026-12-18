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
