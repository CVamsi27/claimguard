import { DatabaseSync, backup } from "node:sqlite";
import { existsSync, linkSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
process.umask(0o077);

async function snapshot(source, destination) {
  if (!source || !destination || process.argv.length !== 4)
    throw Error("Provide a source and a new destination");
  if (["", "-wal", "-shm", "-journal"].some((suffix) => existsSync(destination + suffix)))
    throw Error("Destination or its sidecar already exists");
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    db.prepare("SELECT 1 FROM audit_runs LIMIT 1").get();
    // Stage on the destination filesystem. Publishing with a hard link never replaces an existing file.
    const stage = mkdtempSync(join(dirname(destination), ".snapshot-"));
    try {
      const file = join(stage, "snapshot.db");
      await backup(db, file);
      const copy = new DatabaseSync(file, { readOnly: true });
      try {
        if (
          copy.prepare("PRAGMA integrity_check").get()?.integrity_check !== "ok" ||
          copy.prepare("PRAGMA foreign_key_check").get()
        )
          throw Error("SQLite integrity check failed");
      } finally {
        copy.close();
      }
      linkSync(file, destination);
    } finally {
      rmSync(stage, { recursive: true, force: true });
    }
  } finally {
    db.close();
  }
}

try {
  await snapshot(process.argv[2], process.argv[3]);
  console.log("Snapshot created and verified");
} catch (error) {
  console.error(
    "Snapshot failed.",
    error instanceof Error ? error.message : "Check paths and file permissions.",
  );
  process.exitCode = 1;
}
