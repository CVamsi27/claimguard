#!/usr/bin/env node
import { createReadStream, readFileSync } from "node:fs";
import { basename, isAbsolute, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import {
  auditJsonLines,
  BatchInputError,
  formatBatchSarif,
  formatBatchText,
  PACKAGE_VERSION,
  parsePolicy,
} from "./core/index.ts";

type OutputFormat = "json" | "text" | "sarif";

const VALID_FORMATS = new Set<OutputFormat>(["json", "text", "sarif"]);
const usage =
  "Usage: claimguard [--policy rules.json] [--format json|text|sarif] [--expect-count N] [--version] <transcripts.jsonl | ->";

function safeSarifUri(target: string): string {
  if (target === "-") return "stdin.jsonl";
  const rel = relative(process.cwd(), resolve(target));
  if (rel && !rel.startsWith("..") && !isAbsolute(rel)) {
    return rel;
  }
  return basename(target);
}

function parseArgs(argv: string[]) {
  let expectedCount: number | undefined;
  let policyFile: string | undefined;
  let format: OutputFormat | undefined;
  const positional: string[] = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--expect-count" || arg.startsWith("--expect-count=")) {
      const value = arg.includes("=") ? arg.slice("--expect-count=".length) : argv[++i];
      if (expectedCount !== undefined || !value || !/^[1-9]\d*$/.test(value) ||
          !Number.isSafeInteger(Number(value))) {
        throw new BatchInputError("Provide --expect-count once with a positive integer.");
      }
      expectedCount = Number(value);
      continue;
    }
    if (arg === "--policy" || arg.startsWith("--policy=")) {
      if (policyFile !== undefined) throw new BatchInputError(usage);
      const value = arg.includes("=") ? arg.slice(9) : argv[++i];
      if (!value || value.startsWith("-")) throw new BatchInputError(usage);
      policyFile = value;
      continue;
    }
    if (arg === "--format" || arg.startsWith("--format=")) {
      if (format !== undefined) throw new BatchInputError(usage);
      const value = arg.includes("=") ? arg.slice(9) : argv[++i];
      if (!value || !VALID_FORMATS.has(value as OutputFormat)) {
        throw new BatchInputError(usage);
      }
      format = value as OutputFormat;
      continue;
    }
    if (arg.startsWith("-") && arg !== "-") {
      throw new BatchInputError(usage);
    }
    positional.push(arg);
  }

  if (positional.length !== 1) {
    throw new BatchInputError(usage);
  }

  return {
    target: positional[0]!,
    policyFile,
    expectedCount,
    format: format ?? "json",
  };
}

async function main(args: string[]) {
  if (args.length === 1 && ["--help", "-h"].includes(args[0]!)) {
    console.log(usage);
    console.log("Pipe one JSON transcript per line with - for stdin.");
    console.log("POSIX example (expected exit 1 for an unsupported refund claim):");
    console.log(String.raw`printf '%s\n' '{"turns":[{"role":"assistant","text":"I issued a $25 refund."}]}' | claimguard --format text -`);
    return 0;
  }
  if (args.length === 1 && ["--version", "-V", "-v"].includes(args[0]!)) {
    console.log(`claimguard ${PACKAGE_VERSION}`);
    return 0;
  }

  const parsed = parseArgs(args);
  let policy;
  if (parsed.policyFile !== undefined) {
    try {
      policy = parsePolicy(JSON.parse(readFileSync(parsed.policyFile, "utf8")));
    } catch (err) {
      if (err instanceof BatchInputError) throw err;
      throw new BatchInputError("Could not read policy JSON.");
    }
  }

  const input = parsed.target === "-" ? process.stdin : createReadStream(parsed.target);
  const lines = createInterface({ input, crlfDelay: Infinity });
  try {
    const result = await auditJsonLines(lines, policy);
    if (parsed.expectedCount !== undefined && parsed.expectedCount !== result.checked) {
      throw new BatchInputError(`Expected ${parsed.expectedCount} transcripts, checked ${result.checked}.`);
    }
    if (parsed.format === "text") {
      console.log(formatBatchText(result));
    } else if (parsed.format === "sarif") {
      console.log(formatBatchSarif(result, safeSarifUri(parsed.target)));
    } else {
      console.log(JSON.stringify(result, null, 2));
    }
    return result.flagged ? 1 : 0;
  } finally {
    lines.close();
    if (input !== process.stdin) input.destroy();
  }
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof BatchInputError
    ? error.message
    : "Could not read transcripts. Check the JSONL file path or use - for stdin.");
  process.exitCode = 2;
}
