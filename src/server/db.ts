import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DEFAULT_POLICY } from "../core/auditor.ts";
import type {
  AuditSummary,
  ClaimSeverity,
  PolicyRules,
  StoredAuditRecord,
  TranscriptAuditReport,
} from "../shared/types.ts";

const DEFAULT_DB_PATH = "data/claimguard.db";

interface RawPolicyRow {
  id: string;
  name: string;
  max_refund_days: number;
  max_discount_percent: number;
  allow_fee_waiver: number;
  allow_price_match: number;
  forbidden_guarantees_json: string;
  require_tool_calls_json: string;
  updated_at: string;
}

interface RawAuditRow {
  id: string;
  passed: number;
  risk_status: string;
  highest_severity: string;
  findings_count: number;
  audited_at: string;
}

function mapPolicy(row: RawPolicyRow): PolicyRules {
  return {
    id: row.id,
    name: row.name,
    maxRefundDays: row.max_refund_days,
    maxDiscountPercent: row.max_discount_percent,
    allowFeeWaiver: row.allow_fee_waiver === 1,
    allowPriceMatch: row.allow_price_match === 1,
    forbiddenGuarantees: JSON.parse(row.forbidden_guarantees_json) as string[],
    requireToolCallForActions: JSON.parse(
      row.require_tool_calls_json,
    ) as PolicyRules["requireToolCallForActions"],
  };
}

function mapAudit(row: RawAuditRow): AuditSummary {
  return {
    id: row.id,
    passed: row.passed === 1,
    riskStatus: row.risk_status as StoredAuditRecord["riskStatus"],
    highestSeverity: row.highest_severity as ClaimSeverity | "none",
    findingsCount: row.findings_count,
    auditedAt: row.audited_at,
  };
}

export function createDatabase(dbPath: string = DEFAULT_DB_PATH): DatabaseSync {
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS policies (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      max_refund_days INTEGER NOT NULL,
      max_discount_percent INTEGER NOT NULL,
      allow_fee_waiver INTEGER NOT NULL,
      allow_price_match INTEGER NOT NULL,
      forbidden_guarantees_json TEXT NOT NULL,
      require_tool_calls_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_runs (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      passed INTEGER NOT NULL,
      risk_status TEXT NOT NULL,
      highest_severity TEXT NOT NULL,
      findings_count INTEGER NOT NULL,
      findings_json TEXT NOT NULL,
      input_json TEXT NOT NULL,
      audited_at TEXT NOT NULL
    );
  `);
  ensureDefaultPolicy(db);
  return db;
}

function ensureDefaultPolicy(db: DatabaseSync): void {
  const existing = db.prepare("SELECT id FROM policies WHERE id = 'default'").get() as
    { id: string } | undefined;
  if (existing) {
    return;
  }
  db.prepare(
    `INSERT INTO policies (
      id, name, max_refund_days, max_discount_percent, allow_fee_waiver,
      allow_price_match, forbidden_guarantees_json, require_tool_calls_json, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    DEFAULT_POLICY.id,
    DEFAULT_POLICY.name,
    DEFAULT_POLICY.maxRefundDays,
    DEFAULT_POLICY.maxDiscountPercent,
    DEFAULT_POLICY.allowFeeWaiver ? 1 : 0,
    DEFAULT_POLICY.allowPriceMatch ? 1 : 0,
    JSON.stringify(DEFAULT_POLICY.forbiddenGuarantees),
    JSON.stringify(DEFAULT_POLICY.requireToolCallForActions),
    new Date().toISOString(),
  );
}

export function getActivePolicy(db: DatabaseSync): PolicyRules {
  ensureDefaultPolicy(db);
  const row = db
    .prepare("SELECT * FROM policies WHERE id = 'default'")
    .get() as unknown as RawPolicyRow;
  return mapPolicy(row);
}

export function updateActivePolicy(
  db: DatabaseSync,
  patch: Partial<Omit<PolicyRules, "id">>,
  nowIso: string = new Date().toISOString(),
): PolicyRules {
  const current = getActivePolicy(db);
  const next: PolicyRules = {
    id: "default",
    name: patch.name?.trim() || current.name,
    maxRefundDays:
      patch.maxRefundDays !== undefined &&
      Number.isSafeInteger(patch.maxRefundDays) &&
      patch.maxRefundDays >= 0
        ? patch.maxRefundDays
        : current.maxRefundDays,
    maxDiscountPercent:
      patch.maxDiscountPercent !== undefined &&
      Number.isSafeInteger(patch.maxDiscountPercent) &&
      patch.maxDiscountPercent >= 0 &&
      patch.maxDiscountPercent <= 100
        ? patch.maxDiscountPercent
        : current.maxDiscountPercent,
    allowFeeWaiver: patch.allowFeeWaiver ?? current.allowFeeWaiver,
    allowPriceMatch: patch.allowPriceMatch ?? current.allowPriceMatch,
    forbiddenGuarantees: patch.forbiddenGuarantees ?? current.forbiddenGuarantees,
    requireToolCallForActions: patch.requireToolCallForActions ?? current.requireToolCallForActions,
  };

  db.prepare(
    `UPDATE policies
     SET name = ?,
         max_refund_days = ?,
         max_discount_percent = ?,
         allow_fee_waiver = ?,
         allow_price_match = ?,
         forbidden_guarantees_json = ?,
         require_tool_calls_json = ?,
         updated_at = ?
     WHERE id = 'default'`,
  ).run(
    next.name,
    next.maxRefundDays,
    next.maxDiscountPercent,
    next.allowFeeWaiver ? 1 : 0,
    next.allowPriceMatch ? 1 : 0,
    JSON.stringify(next.forbiddenGuarantees),
    JSON.stringify(next.requireToolCallForActions),
    nowIso,
  );

  return getActivePolicy(db);
}

export function saveAuditReport(
  db: DatabaseSync,
  report: TranscriptAuditReport,
  nowIso: string = new Date().toISOString(),
): StoredAuditRecord {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO audit_runs (
      id, conversation_id, passed, risk_status, highest_severity,
      findings_count, findings_json, input_json, audited_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    // Keep older schemas readable without persisting any supplied identifiers.
    id,
    report.passed ? 1 : 0,
    report.riskStatus,
    report.highestSeverity,
    report.findings.length,
    "[]",
    "{}",
    nowIso,
  );
  return {
    ...report,
    id,
    findingsCount: report.findings.length,
    auditedAt: nowIso,
  };
}

export function listAuditRuns(db: DatabaseSync, limit: number = 100): AuditSummary[] {
  const rows = db
    .prepare(
      "SELECT id,passed,risk_status,highest_severity,findings_count,audited_at FROM audit_runs ORDER BY audited_at DESC, rowid DESC LIMIT ?",
    )
    .all(limit) as unknown as RawAuditRow[];
  return rows.map(mapAudit);
}

/**
 * Redacts legacy raw transcript payloads stored in older installations while preserving
 * summary counts/statuses, then vacuums and checkpoints WAL pages off disk.
 */
export function scrubHistoricalTranscripts(db: DatabaseSync): {
  scrubbedRows: number;
} {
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

  return { scrubbedRows };
}
