import { existsSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

process.umask(0o077);

function runScrub(dbPath) {
  if (!dbPath || process.argv.length !== 3) {
    throw new Error("Usage: node scrub-historical-transcripts.mjs <dbPath>");
  }
  if (!existsSync(dbPath) || !statSync(dbPath).isFile()) {
    throw new Error(`Database file not found: ${dbPath}`);
  }

  const db = new DatabaseSync(dbPath);
  try {
    db.prepare("SELECT 1 FROM audit_runs LIMIT 1").get();
    db.exec("BEGIN IMMEDIATE");
    let scrubbedRows = 0;
    try {
      const result = db
        .prepare(
          `UPDATE audit_runs
           SET conversation_id = id,
               findings_json = '[]',
               input_json = '{}'
           WHERE conversation_id != id
              OR findings_json != '[]'
              OR input_json != '{}'`,
        )
        .run();
      scrubbedRows = Number(result.changes ?? 0);
      db.exec("COMMIT");
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // Ignore rollback error if transaction already aborted.
      }
      throw err;
    }

    if (scrubbedRows > 0) {
      db.exec("VACUUM");
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    }

    if (
      db.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok" ||
      db.prepare("PRAGMA foreign_key_check").get()
    ) {
      throw new Error("SQLite integrity check failed after scrub");
    }

    return scrubbedRows;
  } finally {
    db.close();
  }
}

try {
  const count = runScrub(process.argv[2]);
  console.log(`Scrubbed ${count} historical audit row(s) and verified SQLite integrity.`);
} catch (error) {
  console.error(
    "Historical scrub failed:",
    error instanceof Error ? error.message : "Unknown error",
  );
  process.exitCode = 1;
}
