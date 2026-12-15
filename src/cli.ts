#!/usr/bin/env node
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { auditTranscript, isTranscript } from "./core/index.ts";

async function auditFile(file: string) {
  const input = file === "-" ? process.stdin : createReadStream(file);
  const lines = createInterface({ input, crlfDelay: Infinity });
  let line = 0;
  let checked = 0;
  let flagged = 0;
  const issues = [];
  for await (const raw of lines) {
    line++;
    if (!raw.trim()) continue;
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      value = undefined;
    }
    if (!isTranscript(value)) {
      console.error(`Invalid transcript on line ${line}`);
      return 2;
    }
    const report = auditTranscript(value);
    checked++;
    if (!report.passed) flagged++;
    for (const { turnIndex, kind, severity } of report.findings) {
      issues.push({ line, turnIndex, kind, severity });
    }
  }
  if (!checked) {
    console.error("Expected at least one JSONL transcript.");
    return 2;
  }
  console.log(JSON.stringify({ checked, flagged, issues }, null, 2));
  return flagged ? 1 : 0;
}

const args = process.argv.slice(2);
if (args.length !== 1 || ["--help", "-h"].includes(args[0])) {
  console.log("Usage: claimguard <transcripts.jsonl | ->");
  process.exitCode = args.length === 1 ? 0 : 2;
} else {
  try {
    process.exitCode = await auditFile(args[0]);
  } catch {
    console.error("Could not read transcripts.");
    process.exitCode = 2;
  }
}
