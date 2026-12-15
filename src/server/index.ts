import { runtimeConfig } from "./runtime.ts";
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { createDatabase } from "./db.ts";

process.umask(0o077);
const { port, hostname, dbPath, access } = runtimeConfig(process.env);

const db = createDatabase(dbPath);
const app = createApp({ access, db });

const server = serve(
  {
    fetch: app.fetch,
    port,
    hostname,
  },
  (info) => {
    console.log(`ClaimGuard API listening on http://${hostname}:${info.port}`);
  },
);

let shuttingDown = false;

function shutdown(signal: string) {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.log(`\n[claimguard] Received ${signal}, shutting down...`);
  (server as { closeIdleConnections?: () => void }).closeIdleConnections?.();
  server.close(() => {
    try {
      db.close();
    } catch {
      // Ignore close error on exit.
    }
    process.exit(0);
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
