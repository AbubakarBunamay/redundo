#!/usr/bin/env node
import { resolve } from "node:path";
import { findHelpers } from "./search";
import { diagnosticLines, renderFindJson, renderFindText, renderJson, renderText } from "./report";
import { scanRepository, scanStagedRepository } from "./scanner";

interface Arguments {
  command: "scan" | "find";
  base?: string;
  head: string;
  ref: string;
  format: "text" | "json";
  cwd?: string;
  staged: boolean;
  near: boolean;
  query?: string;
}

function usage(): string {
  return [
    "Find the code you already wrote.",
    "",
    "Usage:",
    "  redundo scan --base <ref> [--head <ref>] [--near] [--format text|json] [--cwd <path>]",
    "  redundo scan --staged [--near] [--format text|json] [--cwd <path>]",
    "  redundo find \"format fuel cost\" [--ref <ref>] [--staged] [--format text|json] [--cwd <path>]",
    "",
    "Findings are advisory. Operational failures exit 2; findings and empty search results exit 0.",
  ].join("\n");
}

function parseArguments(argv: string[]): Arguments {
  const command = argv.shift();
  if (command !== "scan" && command !== "find") throw new Error("Use the scan or find command.");
  const args: Arguments = { command, head: "HEAD", ref: "HEAD", format: "text", staged: false, near: false };
  const positional: string[] = [];
  const valueFlags = new Set(["--base", "--head", "--ref", "--format", "--cwd"]);
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg) continue;
    if (!arg.startsWith("--")) { positional.push(arg); continue; }
    if (arg === "--staged") { args.staged = true; continue; }
    if (arg === "--near") { args.near = true; continue; }
    if (!valueFlags.has(arg)) throw new Error(`Unknown option: ${arg}`);
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`Missing value for ${arg}`);
    index += 1;
    if (arg === "--base") args.base = value;
    else if (arg === "--head") args.head = value;
    else if (arg === "--ref") args.ref = value;
    else if (arg === "--cwd") args.cwd = value;
    else if (value === "text" || value === "json") args.format = value;
    else throw new Error(`Unsupported format: ${value}`);
  }
  if (command === "scan" && !args.staged && !args.base) throw new Error("scan requires --base, unless --staged is used.");
  if (command === "scan" && args.staged && (args.base || args.head !== "HEAD")) throw new Error("--staged cannot be combined with --base or --head.");
  if (command === "find") {
    args.query = positional.join(" ").trim();
    if (!args.query) throw new Error("find requires a search query.");
    if (args.base || args.head !== "HEAD") throw new Error("find accepts --ref rather than --base or --head.");
  } else if (positional.length > 0) throw new Error(`Unexpected argument: ${positional[0]}`);
  return args;
}

export function main(argv = process.argv.slice(2)): number {
  let parsed: Arguments;
  try { parsed = parseArguments(argv); }
  catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n${usage()}\n`);
    return 2;
  }
  const cwd = parsed.cwd ? resolve(parsed.cwd) : process.cwd();
  if (parsed.command === "scan") {
    const report = parsed.staged ? scanStagedRepository(cwd, { near: parsed.near }) : scanRepository(cwd, parsed.base!, parsed.head, { near: parsed.near });
    process.stdout.write(parsed.format === "json" ? renderJson(report) : `${renderText(report)}\n`);
    if (report.diagnostics.length > 0) process.stderr.write(`${diagnosticLines(report.diagnostics)}\n`);
    return report.status === "complete" ? 0 : 2;
  }
  const report = findHelpers(cwd, parsed.query!, parsed.ref, parsed.staged);
  process.stdout.write(parsed.format === "json" ? renderFindJson(report) : `${renderFindText(report)}\n`);
  if (report.diagnostics.length > 0) process.stderr.write(`${diagnosticLines(report.diagnostics)}\n`);
  return report.status === "complete" ? 0 : 2;
}

if (require.main === module) process.exitCode = main();
