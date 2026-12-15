import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { createDatabase } from "../src/server/db.ts";
test("snapshot validates the application schema, includes live WAL writes and refuses overwrites", (t) => {
  const root = mkdtempSync(join(tmpdir(), "sqlite-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, "service.db"),
    out = join(root, "copy.db"),
    wrong = join(root, "other.db");
  const run = (input: string, dest: string) =>
    spawnSync(process.execPath, ["scripts/snapshot.mjs", input, dest], {
      encoding: "utf8",
      timeout: 10000,
    });
  const db = createDatabase(source);
  try {
    db.exec("CREATE TABLE smoke(id INTEGER); INSERT INTO smoke VALUES (257)");
    const result = run(source, out);
    assert.equal(result.status, 0, result.stderr);
    db.exec("DELETE FROM smoke");
    assert.equal(run(source, out).status, 1);
    const restored = new DatabaseSync(out, { readOnly: true });
    try {
      assert.equal(restored.prepare("SELECT id FROM smoke").get()?.id, 257);
    } finally {
      restored.close();
    }
    new DatabaseSync(wrong).close();
    assert.equal(run(wrong, join(root, "bad.db")).status, 1);
    assert.equal(existsSync(join(root, "bad.db")), false);
    writeFileSync(join(root, "new.db-wal"), "stale");
    assert.equal(run(source, join(root, "new.db")).status, 1);
    assert.equal(readFileSync(join(root, "new.db-wal"), "utf8"), "stale");
  } finally {
    db.close();
  }
});
