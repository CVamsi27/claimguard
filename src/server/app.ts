import { Hono } from "hono";
import type { DatabaseSync } from "node:sqlite";
import { auditTranscript, guardAssistantReply } from "../core/auditor.ts";
import type {
  ToolCallLog,
  TranscriptAuditInput,
} from "../shared/types.ts";
import {
  getActivePolicy,
  listAuditRuns,
  saveAuditReport,
  updateActivePolicy,
} from "./db.ts";
import { createStaticMiddleware } from "./static.ts";

export interface AppConfig {
  db: DatabaseSync;
  clientDistDir?: string;
}

export function createApp(config: AppConfig): Hono {
  const app = new Hono();

  app.get("/healthz", (c) => {
    const row = config.db
      .prepare("SELECT COUNT(*) AS n FROM audit_runs")
      .get() as { n: number };
    return c.json({
      ok: true,
      service: "claimguard",
      auditRuns: row.n,
    });
  });

  app.get("/api/policy", (c) => {
    return c.json({ policy: getActivePolicy(config.db) });
  });

  app.put("/api/policy", async (c) => {
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) {
      return c.json({ error: "Invalid JSON body" }, 400);
    }

    const policy = updateActivePolicy(config.db, {
      name: typeof body.name === "string" ? body.name : undefined,
      maxRefundDays:
        typeof body.maxRefundDays === "number" ? body.maxRefundDays : undefined,
      maxDiscountPercent:
        typeof body.maxDiscountPercent === "number"
          ? body.maxDiscountPercent
          : undefined,
      allowFeeWaiver:
        typeof body.allowFeeWaiver === "boolean" ? body.allowFeeWaiver : undefined,
      allowPriceMatch:
        typeof body.allowPriceMatch === "boolean" ? body.allowPriceMatch : undefined,
      forbiddenGuarantees: Array.isArray(body.forbiddenGuarantees)
        ? body.forbiddenGuarantees.filter((x): x is string => typeof x === "string")
        : undefined,
    });

    return c.json({ policy });
  });

  app.get("/api/audits", (c) => {
    return c.json({ audits: listAuditRuns(config.db) });
  });

  app.post("/api/audit", async (c) => {
    const body = (await c.req.json().catch(() => null)) as
      | TranscriptAuditInput
      | { transcripts: TranscriptAuditInput[] }
      | null;

    if (!body) {
      return c.json({ error: "Invalid JSON body" }, 400);
    }

    const policy = getActivePolicy(config.db);
    const items =
      "transcripts" in body && Array.isArray(body.transcripts)
        ? body.transcripts
        : [body as TranscriptAuditInput];

    if (items.length === 0 || !items.every((t) => Array.isArray(t?.turns))) {
      return c.json({ error: "Each transcript must include a turns array" }, 400);
    }

    const stored = items.map((item) => {
      const report = auditTranscript(item, policy);
      return saveAuditReport(config.db, item, report);
    });

    if (items.length === 1 && !("transcripts" in body)) {
      return c.json({ audit: stored[0] }, 201);
    }
    return c.json({ audits: stored }, 201);
  });

  app.post("/api/guard", async (c) => {
    const body = (await c.req.json().catch(() => null)) as {
      draftText?: string;
      orderAgeDays?: number | null;
      toolCalls?: ToolCallLog[];
    } | null;

    if (!body || typeof body.draftText !== "string") {
      return c.json({ error: "draftText is required" }, 400);
    }

    const policy = getActivePolicy(config.db);
    const decision = guardAssistantReply(body.draftText, {
      policy,
      toolCalls: Array.isArray(body.toolCalls) ? body.toolCalls : [],
      orderAgeDays:
        typeof body.orderAgeDays === "number" ? body.orderAgeDays : undefined,
    });

    return c.json(decision);
  });

  app.use("*", createStaticMiddleware(config.clientDistDir));

  return app;
}
