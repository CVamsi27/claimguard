import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Hono } from "hono";
import { bearerAuth } from "hono/bearer-auth";
import { basicAuth } from "hono/basic-auth";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";

export interface OperatorAccess {
  decisionToken?: string;
  password: string;
  origin: string;
}
const local = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export function runtimeConfig(env: NodeJS.ProcessEnv) {
  const hostname = env.HOST?.trim() || "127.0.0.1";
  const port = Number(env.PORT ?? 4631);
  const dbPath = env.CLAIMGUARD_DB_PATH?.trim() || undefined;
  const password = env.CLAIMGUARD_OPERATOR_PASSWORD;
  const origin = env.CLAIMGUARD_ORIGIN;
  const production = env.NODE_ENV === "production" || !local.has(hostname);
  let access: OperatorAccess | undefined;
  const decisionToken = env.CLAIMGUARD_DECISION_TOKEN;
  if (production || password || origin || decisionToken) {
    if (!password || !/^[!-~]{32,256}$/.test(password))
      throw Error("Set CLAIMGUARD_OPERATOR_PASSWORD to a random 32–256 character ASCII string");
    if (
      !origin ||
      !URL.canParse(origin) ||
      !origin.startsWith("https://") ||
      new URL(origin).origin !== origin
    )
      throw Error("Set CLAIMGUARD_ORIGIN to the exact HTTPS origin without a trailing slash");
    if (
      decisionToken &&
      (!/^[a-zA-Z0-9_-]{32,256}$/.test(decisionToken) || decisionToken === password)
    )
      throw Error(
        "Set CLAIMGUARD_DECISION_TOKEN to a separate random URL-safe string of 32–256 characters",
      );
    access = { password, origin, decisionToken };
  }
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error("Invalid PORT");
  if (production) {
    if (!dbPath || !isAbsolute(dbPath))
      throw Error("Set CLAIMGUARD_DB_PATH to an absolute persistent file path");
    if (!existsSync(join(import.meta.dirname, "../../dist/client/index.html")))
      throw Error("Run npm run build before production startup");
  }
  return { access, production, hostname, port, dbPath };
}

export function installBoundary(app: Hono, db: DatabaseSync, access?: OperatorAccess) {
  const decision = access?.decisionToken && bearerAuth({ token: access.decisionToken });
  const authenticate =
    access &&
    basicAuth({
      username: "operator",
      password: access.password,
      realm: "claimguard",
    });
  app.onError((error, c) => {
    if (error instanceof HTTPException) return error.getResponse();
    console.error("Request failed", c.req.method, c.req.routePath);
    return c.json({ error: "Internal server error" }, 500);
  });
  app.use("*", async (c, next) => {
    c.header(
      "Content-Security-Policy",
      "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'; worker-src 'self'",
    );
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("X-Frame-Options", "DENY");
    c.header("Cache-Control", "no-store");
    await next();
  });
  app.get("/healthz", (c) => c.json({ ok: true }));
  app.get("/readyz", (c) => {
    try {
      db.prepare("SELECT 1 FROM audit_runs LIMIT 1").get();
      return c.json({ ok: true });
    } catch {
      return c.json({ ok: false }, 503);
    }
  });
  app.use("*", async (c, next) => {
    const url = new URL(c.req.url);
    if (!access && !local.has(url.hostname)) return c.json({ error: "Invalid host" }, 403);

    const origin = c.req.header("Origin");
    const site = c.req.header("Sec-Fetch-Site");
    if (
      (origin !== undefined && origin !== (access?.origin ?? url.origin)) ||
      (site && site !== "same-origin" && site !== "none" && !["GET", "HEAD"].includes(c.req.method))
    )
      return c.json({ error: "Invalid origin" }, 403);
    if (
      decision &&
      c.req.method === "POST" &&
      c.req.path === "/api/guard" &&
      /^Bearer /i.test(c.req.header("Authorization") ?? "")
    )
      return decision(c, next);
    if (authenticate) return authenticate(c, next);
    await next();
  });
  app.use(
    "/api/*",
    bodyLimit({
      maxSize: 1024 * 1024,
      onError: (c) => c.json({ error: "Request exceeds 1 MiB" }, 413),
    }),
  );
}
