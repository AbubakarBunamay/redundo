#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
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
  exact: boolean;
  query?: string;
}

function usage(): string {
  return [
    "Find the code you already wrote.",
    "",
    "Usage:",
    "  redundo scan --base <ref> [--head <ref>] [--exact | --near] [--format text|json] [--cwd <path>]",
    "  redundo scan --staged [--exact | --near] [--format text|json] [--cwd <path>]",
    "  redundo find \"format fuel cost\" [--ref <ref>] [--staged] [--format text|json] [--cwd <path>]",
    "",
    "Options:",
    "  --base <ref>      Compare against the merge base with this revision",
    "  --head <ref>      Revision to scan (default: HEAD)",
    "  --staged          Read the staged index instead of a commit",
    "  --exact           Report exact matches only, without likely ones",
    "  --near            Also report similar code, which needs more review",
    "  --ref <ref>       Revision to search with find (default: HEAD)",
    "  --format <type>   text or json (default: text)",
    "  --cwd <path>      Run in another directory",
    "  -h, --help        Show this help",
    "  -v, --version     Show the version",
    "",
    "Findings are advisory. Operational failures exit 2; findings and empty search results exit 0.",
  ].join("\n");
}

const VALUE_FLAGS = new Set(["--base", "--head", "--ref", "--format", "--cwd"]);
const SHARED_FLAGS = ["--staged", "--format", "--cwd"];
const COMMAND_FLAGS = { scan: new Set([...SHARED_FLAGS, "--base", "--head", "--exact", "--near"]), find: new Set([...SHARED_FLAGS, "--ref"]) };

function parseArguments(argv: string[]): Arguments {
  const [command, ...rest] = argv;
  if (command !== "scan" && command !== "find") throw new Error(command ? `Unknown command: ${command}. Use scan or find.` : "Use the scan or find command.");
  const flags = new Map<string, string>();
  const positional: string[] = [];
  while (rest.length > 0) {
    const arg = rest.shift()!;
    if (arg === "--") { positional.push(...rest.splice(0)); break; }
    if (!arg.startsWith("-") || arg === "-") { positional.push(arg); continue; }
    const equals = arg.indexOf("=");
    const flag = equals === -1 ? arg : arg.slice(0, equals);
    if (!COMMAND_FLAGS[command].has(flag)) throw new Error(`Unknown option for ${command}: ${flag}`);
    if (!VALUE_FLAGS.has(flag)) {
      if (equals !== -1) throw new Error(`${flag} does not take a value.`);
      flags.set(flag, "");
      continue;
    }
    const value = equals === -1 ? rest.shift() : arg.slice(equals + 1);
    if (!value || (equals === -1 && value.startsWith("-"))) throw new Error(`Missing value for ${flag}`);
    flags.set(flag, value);
  }
  const staged = flags.has("--staged");
  const format = flags.get("--format") ?? "text";
  if (format !== "text" && format !== "json") throw new Error(`Unsupported format: ${format}`);
  if (command === "scan") {
    if (!staged && !flags.has("--base")) throw new Error("scan requires --base, unless --staged is used.");
    if (staged && (flags.has("--base") || flags.has("--head"))) throw new Error("--staged cannot be combined with --base or --head.");
    if (flags.has("--exact") && flags.has("--near")) throw new Error("--exact cannot be combined with --near.");
    if (positional.length > 0) throw new Error(`Unexpected argument: ${positional[0]}`);
  } else if (staged && flags.has("--ref")) throw new Error("--staged cannot be combined with --ref.");
  const query = positional.join(" ").trim();
  if (command === "find" && !query) throw new Error("find requires a search query.");
  return { command, base: flags.get("--base"), head: flags.get("--head") ?? "HEAD", ref: flags.get("--ref") ?? "HEAD", format, cwd: flags.get("--cwd"), staged, near: flags.has("--near"), exact: flags.has("--exact"), query };
}

function version(): string {
  return (JSON.parse(readFileSync(join(__dirname, "../../package.json"), "utf8")) as { version: string }).version;
}

export function main(argv = process.argv.slice(2)): number {
  const literal = argv.indexOf("--");
  const options = literal === -1 ? argv : argv.slice(0, literal);
  if (argv[0] === "help" || options.some((arg) => arg === "--help" || arg === "-h")) { process.stdout.write(`${usage()}\n`); return 0; }
  if (argv[0] === "--version" || argv[0] === "-v") { process.stdout.write(`${version()}\n`); return 0; }
  let parsed: Arguments;
  try { parsed = parseArguments(argv); }
  catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\nRun redundo --help for usage.\n`);
    return 2;
  }
  const cwd = parsed.cwd ? resolve(parsed.cwd) : process.cwd();
  if (parsed.command === "scan") {
    const options = { near: parsed.near, exact: parsed.exact };
    const report = parsed.staged ? scanStagedRepository(cwd, options) : scanRepository(cwd, parsed.base!, parsed.head, options);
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
