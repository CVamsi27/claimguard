import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { cpSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const root = mkdtempSync(join(tmpdir(), "claimguard-smoke-"));
const password = randomBytes(32).toString("hex");
const origin = "https://smoke.example.org";
const headers = {
  authorization: "Basic " + Buffer.from("operator:" + password).toString("base64"),
  origin,
};
async function exercise(file, check) {
  const child = spawn(process.execPath, ["dist/server/index.mjs"], {
    cwd: root,
    env: {
      PORT: "0",
      HOST: "127.0.0.1",
      CLAIMGUARD_DB_PATH: file,
      CLAIMGUARD_OPERATOR_PASSWORD: password,
      CLAIMGUARD_ORIGIN: origin,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk) => {
      output += chunk;
    });
  const exit = once(child, "exit");
  try {
    for (let i = 0; i < 200 && child.exitCode === null && !output.includes("listening on"); i++)
      await delay(50);
    const base = output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    assert.ok(!output.includes(password), "Secrets in startup output");
    assert.ok(base, output);
    const get = (path, options = {}) =>
      fetch(base + path, {
        headers,
        signal: AbortSignal.timeout(5000),
        ...options,
      });
    assert.equal((await get("/readyz", { headers: {} })).status, 200);
    assert.equal((await get("/", { headers: {} })).status, 401);
    const page = await get("/");
    assert.equal(page.status, 200);
    const asset = (await page.text()).match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
    assert.ok(asset);
    assert.equal((await get(asset)).status, 200);
    await check(get);
  } finally {
    child.kill("SIGTERM");
    const timeout = setTimeout(() => child.kill("SIGKILL"), 5000);
    const [code] = await exit;
    clearTimeout(timeout);
    assert.equal(code, 0, "Service shutdown failed");
  }
}

function snapshot(from, to, expected = 0) {
  const result = spawnSync(process.execPath, ["dist/server/snapshot.mjs", from, to], {
    cwd: root,
    encoding: "utf8",
    timeout: 10000,
  });
  assert.equal(result.status, expected, result.stderr);
}
try {
  // Only the files shipped to the operator are available in this directory.
  for (const dir of ["client", "server"])
    cpSync("dist/" + dir, join(root, "dist", dir), { recursive: true });
  const unsafe = spawnSync(process.execPath, ["dist/server/index.mjs"], {
    cwd: root,
    env: { HOST: "127.0.0.1", PORT: "0" },
    encoding: "utf8",
    timeout: 2000,
  });
  assert.equal(unsafe.status, 1, "Standalone service accepted a missing operator password");
  assert.match(unsafe.stderr, /OPERATOR_PASSWORD/);
  const live = join(root, "live.db"),
    backup = join(root, "snapshot.db"),
    restored = join(root, "restored.db");
  await exercise(live, async (get) => {
    const result = await get("/api/policy", {
      method: "PUT",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ maxRefundDays: 17 }),
    });
    assert.equal(result.status, 200);
    snapshot(live, backup);
    snapshot(live, backup, 1);
    assert.equal(statSync(backup).mode & 0o077, 0);
    assert.equal(statSync(live).mode & 0o077, 0);
  });
  snapshot(backup, restored);
  await exercise(restored, async (get) => {
    const data = await (await get("/api/policy")).json();
    assert.equal(data.policy.maxRefundDays, 17);
  });
  console.log(
    "Isolated production startup, authenticated write, live snapshot, restore and shutdown passed",
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
