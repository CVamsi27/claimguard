#!/usr/bin/env node
import { createReadStream, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { auditJsonLines, BatchInputError, parsePolicy } from "./core/index.ts";

const usage = "Usage: claimguard [--policy rules.json] [--version] <transcripts.jsonl | ->";

async function main(args: string[]) {
  if (args.length === 1 && ["--help", "-h"].includes(args[0])) {
    console.log(usage);
    return 0;
  }
  if (args.length === 1 && ["--version", "-V", "-v"].includes(args[0])) {
    console.log("claimguard 0.1.0");
    return 0;
  }
  const index = args.indexOf("--policy");
  let policy;
  if (index >= 0) {
    const file = args[index + 1];
    if (!file || file.startsWith("-")) throw new BatchInputError(usage);
    try {
      policy = parsePolicy(JSON.parse(readFileSync(file, "utf8")));
    } catch (err) {
      if (err instanceof BatchInputError) throw err;
      throw new BatchInputError("Could not read policy JSON.");
    }
    args.splice(index, 2);
  }
  if (args.length !== 1 || (args[0].startsWith("-") && args[0] !== "-"))
    throw new BatchInputError(usage);
  const input = args[0] === "-" ? process.stdin : createReadStream(args[0]);
  const lines = createInterface({ input, crlfDelay: Infinity });
  try {
    const result = await auditJsonLines(lines, policy);
    console.log(JSON.stringify(result, null, 2));
    return result.flagged ? 1 : 0;
  } finally {
    lines.close();
    if (input !== process.stdin) input.destroy();
  }
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof BatchInputError ? error.message : "Could not read transcripts.");
  process.exitCode = 2;
}
