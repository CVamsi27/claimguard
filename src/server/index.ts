import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { createDatabase } from "./db.ts";

const port = Number(process.env.PORT) || 4631;
const hostname = process.env.HOST ?? "127.0.0.1";
const dbPath = process.env.CLAIMGUARD_DB_PATH;

const db = createDatabase(dbPath);
const app = createApp({ db });

const server = serve(
  {
    fetch: app.fetch,
    port,
    hostname,
  },
  (info) => {
    console.log(
      `ClaimGuard API listening on http://${hostname}:${info.port}`,
    );
  },
);

let shuttingDown = false;

function shutdown(signal: string) {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.log(`\n[claimguard] Received ${signal}, shutting down...`);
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
