import { spawn } from "node:child_process";

const children = [];
let shuttingDown = false;

function shutdown(signal = "SIGTERM", exitCode = 0) {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;

  for (const child of children) {
    if (!child.killed && child.exitCode === null) {
      child.kill(signal);
    }
  }

  setTimeout(() => {
    for (const child of children) {
      if (!child.killed && child.exitCode === null) {
        child.kill("SIGKILL");
      }
    }
    process.exit(exitCode);
  }, 1500).unref();
}

function startProcess(command, args, label) {
  const child = spawn(command, args, {
    stdio: "inherit",
    env: process.env,
  });
  children.push(child);

  child.on("exit", (code, signal) => {
    if (shuttingDown) {
      return;
    }
    const reason = signal ? `signal ${signal}` : `code ${code ?? 0}`;
    console.error(`[dev] ${label} exited (${reason}); stopping dev processes.`);
    shutdown("SIGTERM", code ?? 1);
  });

  child.on("error", (err) => {
    console.error(`[dev] Failed to start ${label}:`, err);
    shutdown("SIGTERM", 1);
  });

  return child;
}

process.on("SIGINT", () => shutdown("SIGINT", 0));
process.on("SIGTERM", () => shutdown("SIGTERM", 0));

startProcess(process.execPath, ["--watch", "src/server/index.ts"], "api-server");
const npxCmd = process.platform === "win32" ? "npx.cmd" : "npx";
startProcess(npxCmd, ["vite"], "vite");
