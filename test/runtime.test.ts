import { spawnSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createApp } from "../src/server/app.ts";
import { createDatabase } from "../src/server/db.ts";

const password = randomBytes(32).toString("hex");
const origin = "https://console.example.org";
const authorization = "Basic " + Buffer.from("operator:" + password).toString("base64");
function fixture() {
  const db = createDatabase(":memory:");
  const app = createApp({ db, access: { password, origin } });
  return { db, app };
}
test("dashboard, API and downloads require operator access, including wrong passwords", async (t) => {
  const { db, app } = fixture();
  t.after(() => db.close());
  for (const path of ["/", "/assets/main.js", "/api/audits"]) {
    const res = await app.request(origin + path);
    assert.equal(res.status, 401);
    assert.match(res.headers.get("www-authenticate") ?? "", /^Basic/);
  }
  const url = origin + "/api/audits";
  assert.equal(
    (
      await app.request(url, {
        headers: {
          authorization: "Basic " + Buffer.from("operator:wrong").toString("base64"),
        },
      })
    ).status,
    401,
  );
  const allowed = await app.request(url, { headers: { authorization } });
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers.get("cache-control"), "no-store");
  assert.match(allowed.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
});
test("rejects foreign browser writes and oversized requests even for the operator", async (t) => {
  const { db, app } = fixture();
  t.after(() => db.close());
  const url = origin + "/api/audit";
  const foreign: Record<string, string>[] = [
    { origin: "https://other.example.org" },
    { origin: "null" },
    { "sec-fetch-site": "cross-site" },
  ];
  for (const extra of foreign) {
    const result = await app.request(url, {
      method: "POST",
      headers: { authorization, ...extra },
      body: "{}",
    });
    assert.equal(result.status, 403);
  }
  const send = (body: string) =>
    app.request(url, {
      method: "POST",
      headers: { authorization, origin },
      body,
    });
  assert.equal((await send("{}")).status, 400);
  assert.equal((await send("x".repeat(1024 * 1024 + 1))).status, 413);
});
test("loopback mode rejects untrusted hosts and cross-origin requests", async (t) => {
  const db = createDatabase(":memory:");
  t.after(() => db.close());
  const app = createApp({ db });
  assert.equal((await app.request("http://foreign.invalid/api/")).status, 403);
  assert.equal(
    (
      await app.request("/api/audit", {
        method: "POST",
        headers: { origin: "https://other.invalid" },
        body: "{}",
      })
    ).status,
    403,
  );
});
test("public probes expose only health and fail readiness on a closed database", async () => {
  const { db, app } = fixture();
  try {
    assert.deepEqual(await (await app.request("/healthz")).json(), {
      ok: true,
    });
    assert.equal((await app.request("/readyz")).status, 200);
  } finally {
    db.close();
  }
  assert.equal((await app.request("/readyz")).status, 503);
  assert.equal((await app.request("/healthz")).status, 200);
});

test("startup refuses unsafe production and public binding before creating a database", () => {
  const result = (extra: Record<string, string>) =>
    spawnSync(process.execPath, ["src/server/index.ts"], {
      timeout: 2500,
      encoding: "utf8",
      env: {
        HOST: "127.0.0.1",
        PORT: "0",
        CLAIMGUARD_DB_PATH: ":memory:",
        ...extra,
      },
    });
  const cases: Record<string, string>[] = [
    { NODE_ENV: "production" },
    { HOST: "0.0.0.0" },
    {
      NODE_ENV: "production",
      CLAIMGUARD_OPERATOR_PASSWORD: password,
      CLAIMGUARD_ORIGIN: "http://example.com",
    },
    {
      NODE_ENV: "production",
      CLAIMGUARD_OPERATOR_PASSWORD: "weak",
      CLAIMGUARD_ORIGIN: origin,
    },
    {
      NODE_ENV: "production",
      CLAIMGUARD_OPERATOR_PASSWORD: password,
      CLAIMGUARD_ORIGIN: origin,
    },
  ];
  for (const env of cases) {
    const res = result(env);
    assert.equal(res.status, 1, res.error?.message);
    assert.match(res.stderr, /OPERATOR_PASSWORD|ORIGIN|DB_PATH/);
    assert.ok(!res.stderr.includes(password));
  }
});

test("integration credentials only allow the read-only decision endpoint", async (t) => {
  const db = createDatabase(":memory:");
  t.after(() => db.close());
  const decisionToken = randomBytes(32).toString("hex");
  const app = createApp({ db, access: { password, origin, decisionToken } });
  const headers = { authorization: "Bearer " + decisionToken };
  const path = "/api/guard";
  const options = {
    method: "POST",
    headers,
    body: JSON.stringify({ draftText: "Hello" }),
  };
  assert.equal((await app.request(path, options)).status, 200);
  assert.equal(
    (
      await app.request(path, {
        ...options,
        headers: { authorization: "Bearer invalid" },
      })
    ).status,
    401,
  );
  assert.equal((await app.request(path, { headers })).status, 401);
  assert.equal((await app.request("/api/policy", { headers })).status, 401);
  assert.equal((await app.request("/api/policy", options)).status, 401);
  assert.equal(
    (await app.request(path, { ...options, body: "x".repeat(1024 * 1024 + 1) })).status,
    413,
  );
});
