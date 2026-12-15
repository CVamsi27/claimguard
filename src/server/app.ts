import { Hono } from "hono";
import type { DatabaseSync } from "node:sqlite";
import { auditTranscript, guardAssistantReply } from "../core/auditor.ts";
import { isTranscript } from "../core/validate.ts";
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
    const body: unknown = await c.req.json().catch(() => null);
    const batch = !!body && typeof body === "object" && "transcripts" in body;
    const items = batch ? body.transcripts : [body];
    if (!Array.isArray(items) || !items.length || !items.every(isTranscript)) {
      return c.json({ error: "Invalid transcript, turn or tool evidence" }, 400);
    }
    const policy = getActivePolicy(config.db);
    config.db.exec("BEGIN IMMEDIATE");
    try {
      const stored = items.map(item => saveAuditReport(config.db, item, auditTranscript(item, policy)));
      config.db.exec("COMMIT");
      return batch ? c.json({ audits: stored }, 201) : c.json({ audit: stored[0] }, 201);
    } catch (error) {
      config.db.exec("ROLLBACK");
      throw error;
    }
  });

  app.post("/api/guard", async c => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!body || typeof body.draftText !== "string") return c.json({ error: "draftText is required" }, 400);
    const { orderId, turnIndex, timestamp, orderAgeDays, toolCalls } = body;
    const input: unknown = {
      turns: [{ role: "assistant", text: body.draftText, orderId, turnIndex, timestamp }],
      orderAgeDays, toolCalls,
    };
    if (!isTranscript(input)) return c.json({ error: "Invalid turn or tool evidence" }, 400);
    return c.json(guardAssistantReply(body.draftText, {
      ...input.turns[0], toolCalls: input.toolCalls, orderAgeDays: input.orderAgeDays,
      policy: getActivePolicy(config.db),
    }));
  });

  app.use("*", createStaticMiddleware(config.clientDistDir));

  return app;
}
