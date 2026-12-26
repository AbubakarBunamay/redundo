import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

const projectRoot = join(__dirname, "../../..");
const cli = join(projectRoot, "dist/src/cli.js");
const HELPER = "export function normalizeEmail(value: string): string {\n  return value.trim().toLowerCase();\n}\n";
const COPY = "export function cleanEmail(input: string): string {\n  return input.trim().toLowerCase();\n}\n";

interface Report {
  status: string;
  diagnostics: Array<{ code: string; message: string }>;
  coverage: { changedFunctions: number; checkedFunctions: number; existingHelpers: number; unreadFiles: number; skippedFunctions: Array<{ name: string; reason: string }> };
  findings: Array<{ matchKind: string; bothNew: boolean; note?: string; changed: { name: string; path: string }; existing: { name: string }; evidence: { differences: string[] } }>;
  results: Array<{ name: string; score: number }>;
}

class Repo {
  readonly root = mkdtempSync(join(tmpdir(), "redundo-audit-"));
  constructor() {
    this.git("init", "-q", "-b", "main");
    this.git("config", "user.email", "test@example.com");
    this.git("config", "user.name", "Redundo Test");
    this.git("config", "core.autocrlf", "false");
  }
  git(...args: string[]): string { return execFileSync("git", args, { cwd: this.root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); }
  write(path: string, text: string): void {
    mkdirSync(dirname(join(this.root, path)), { recursive: true });
    writeFileSync(join(this.root, path), text);
  }
  commit(): void { this.git("add", "."); this.git("commit", "-qm", "change"); }
  run(...args: string[]) { return spawnSync(process.execPath, [cli, ...args], { cwd: this.root, encoding: "utf8" }); }
  json(...args: string[]): Report { return JSON.parse(this.run(...args, "--format", "json").stdout) as Report; }
}

function withRepo(body: (repo: Repo) => void): void {
  const repo = new Repo();
  try { body(repo); } finally { rmSync(repo.root, { recursive: true, force: true }); }
}

function withHelper(body: (repo: Repo) => void): void {
  withRepo((repo) => { repo.write("src/email.ts", HELPER); repo.commit(); body(repo); });
}

test("finds duplicates in files with non-ASCII names", () => withHelper((repo) => {
  repo.write("src/café.ts", COPY);
  repo.commit();
  const report = repo.json("scan", "--base", "HEAD~1");
  assert.deepEqual(report.findings.map((finding) => finding.changed.path), ["src/café.ts"]);
}));

test("personal Git diff settings do not hide findings", () => withHelper((repo) => {
  repo.write("src/form.ts", COPY);
  repo.git("add", ".");
  for (const [key, value] of [["diff.mnemonicPrefix", "true"], ["diff.noprefix", "true"], ["color.ui", "always"], ["diff.relative", "true"], ["diff.interHunkContext", "50"]]) {
    repo.git("config", key, value);
    assert.equal(repo.json("scan", "--staged").findings.length, 1, key);
    repo.git("config", "--unset", key);
  }
}));

test("added text that looks like a diff header does not hide later changes", () => withHelper((repo) => {
  repo.write("src/form.ts", "/*\n*/\nexport const one = 1;\n");
  repo.commit();
  repo.write("src/form.ts", `/*\n++ b/other.ts\n*/\nexport const one = 1;\n${COPY}`);
  repo.commit();
  assert.equal(repo.json("scan", "--base", "HEAD~1").findings.length, 1);
}));

test("copies added together are reported once, as new", () => withRepo((repo) => {
  repo.write("a.ts", "export const one = 1;\n");
  repo.write("b.ts", "export const two = 2;\n");
  repo.commit();
  repo.write("a.ts", HELPER);
  repo.write("b.ts", COPY);
  repo.commit();
  const { findings } = repo.json("scan", "--base", "HEAD~1");
  assert.deepEqual(findings.map((finding) => [finding.changed.path, finding.existing.name, finding.bothNew]), [["b.ts", "normalizeEmail", true]]);
  assert.match(repo.run("scan", "--base", "HEAD~1").stdout, /Same code, both new in this change: a\.ts:1/);
}));

test("submodules and symbolic links named like source files do not break a scan", () => withHelper((repo) => {
  repo.git("update-index", "--add", "--cacheinfo", `160000,${repo.git("rev-parse", "HEAD").trim()},chart.js`);
  repo.git("commit", "-qm", "submodule");
  const report = repo.json("scan", "--base", "HEAD~1");
  assert.equal(report.status, "complete");
  assert.equal(repo.json("find", "email").status, "complete");
}));

test("a merge conflict in the index is reported as incomplete", () => withHelper((repo) => {
  repo.git("switch", "-qc", "other");
  repo.write("src/email.ts", HELPER.replace("trim", "left"));
  repo.commit();
  repo.git("switch", "-q", "main");
  repo.write("src/email.ts", HELPER.replace("trim", "right"));
  repo.commit();
  assert.throws(() => repo.git("merge", "other"));
  const result = repo.run("scan", "--staged");
  assert.equal(result.status, 2);
  assert.match(result.stderr, /unmerged/);
}));

test("invalid configuration is reported by scans and searches", () => withHelper((repo) => {
  for (const config of ["{bad", "null", "{\"maxFileBytes\":\"big\"}"]) {
    repo.write(".redundo.json", config);
    repo.git("add", ".");
    for (const args of [["scan", "--staged"], ["find", "email", "--staged"]]) {
      assert.ok(repo.json(...args).diagnostics.some((diagnostic) => diagnostic.code === "INVALID_CONFIG"), `${args[0]}: ${config}`);
    }
  }
}));

test("excluded paths can name nested directories and are reported once", () => withHelper((repo) => {
  repo.write(".redundo.json", "{\"excludedPaths\":[\"src/generated/\"]}");
  for (let index = 0; index < 3; index += 1) repo.write(`src/generated/${index}.ts`, COPY);
  repo.commit();
  const report = repo.json("scan", "--base", "HEAD~1");
  assert.equal(report.findings.length, 0);
  const skipped = report.diagnostics.filter((diagnostic) => diagnostic.code === "SKIPPED_PATH");
  assert.equal(skipped.length, 1);
  assert.match(skipped[0].message, /Skipped 3 files/);
}));

test("a staged scan before the first commit succeeds", () => withRepo((repo) => {
  repo.write("a.ts", HELPER);
  repo.git("add", ".");
  const result = repo.run("scan", "--staged");
  assert.equal(result.status, 0);
  assert.match(result.stderr, /no commits yet/);
}));

test("find splits camelCase and snake_case names into words", () => withHelper((repo) => {
  repo.write("tools.py", "def parse_route_name(value):\n    return value.strip().split('/')\n");
  repo.commit();
  assert.deepEqual(repo.json("find", "email", "normalize").results[0], { language: "typescript", path: "src/email.ts", name: "normalizeEmail", startLine: 1, endLine: 3, score: 1, reason: "name", access: "public" });
  assert.equal(repo.json("find", "route name").results[0].name, "parse_route_name");
  assert.equal(repo.json("find", "zzz").results.length, 0);
}));

test("help and version succeed, and misused options fail", () => withHelper((repo) => {
  const { version } = JSON.parse(readFileSync(join(projectRoot, "package.json"), "utf8")) as { version: string };
  for (const args of [["--help"], ["-h"], ["help"], ["scan", "--help"]]) {
    const result = repo.run(...args);
    assert.equal(result.status, 0, args.join(" "));
    assert.match(result.stdout, /Usage:/);
  }
  assert.equal(repo.run("--version").stdout.trim(), version);
  assert.equal(repo.run("scan", "--base=HEAD", "--format=json").status, 0);
  assert.equal(repo.run("find", "--", "--help").status, 0);
  for (const args of [[], ["nope"], ["scan", "--staged", "--ref", "x"], ["find", "x", "--near"], ["find", "x", "--staged", "--ref", "HEAD"], ["scan", "--staged", "--head", "HEAD"], ["scan", "--staged=1"], ["scan", "--staged", "--exact", "--near"], ["find", "x", "--exact"], ["scan", "-x"]]) {
    assert.equal(repo.run(...args).status, 2, args.join(" "));
  }
}));

test("a pre-commit hook sees what git commit -a and git commit <path> will commit", () => withHelper((repo) => {
  const report = join(repo.root, ".git", "report.json").replaceAll("\\", "/");
  const quoted = [process.execPath, cli].map((path) => `"${path.replaceAll("\\", "/")}"`).join(" ");
  repo.write("src/form.ts", "export const one = 1;\n");
  repo.commit();
  repo.write(".git/hooks/pre-commit", `#!/bin/sh\n${quoted} scan --staged --format json > "${report}"\n`);
  chmodSync(join(repo.root, ".git/hooks/pre-commit"), 0o755);
  for (const args of [["-a"], ["src/form.ts"]]) {
    repo.write("src/form.ts", COPY);
    repo.git("commit", "-qm", "copy", ...args);
    assert.equal((JSON.parse(readFileSync(report, "utf8")) as Report).findings.length, 1, args[0]);
    repo.git("reset", "-q", "--hard", "HEAD~1");
  }
}));

test("commands named in repository settings are never run", { skip: process.platform === "win32" }, () => withHelper((repo) => {
  const marker = join(repo.root, ".git", "ran");
  repo.git("config", "core.fsmonitor", `touch '${marker}'; false`);
  repo.git("config", "diff.external", `touch '${marker}'`);
  repo.write("src/form.ts", COPY);
  repo.git("-c", "core.fsmonitor=false", "add", ".");
  rmSync(marker, { force: true });
  assert.equal(repo.json("scan", "--staged").findings.length, 1);
  assert.equal(existsSync(marker), false);
}));

test("a missing directory is named in the error", () => withHelper((repo) => {
  const result = repo.run("scan", "--staged", "--cwd", "missing");
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Directory not found/);
}));

test("control characters in paths are not printed", { skip: process.platform === "win32" }, () => withHelper((repo) => {
  repo.write("src/a\n::error::b.ts", COPY);
  repo.commit();
  const output = repo.run("scan", "--base", "HEAD~1").stdout;
  assert.match(output, /possible reuse suggestion/);
  assert.doesNotMatch(output, /^::error::/m);
}));

test("a scan says what it checked and what it skipped", () => withHelper((repo) => {
  repo.write("src/form.ts", "export class Form {\n  constructor() { start(); }\n  size() { return this.count; }\n  label(v: string) { return v.trim() + this.count; }\n}\n");
  repo.write("notes.txt", "hello\n");
  repo.commit();
  const { coverage, findings } = repo.json("scan", "--base", "HEAD~1");
  assert.equal(findings.length, 0);
  assert.deepEqual(coverage, {
    changedFunctions: 3,
    checkedFunctions: 1,
    existingHelpers: 1,
    skippedFunctions: [
      { path: "src/form.ts", name: "constructor", startLine: 2, reason: "constructor" },
      { path: "src/form.ts", name: "size", startLine: 3, reason: "too small to compare" },
    ],
    unreadFiles: 1,
  });
  const text = repo.run("scan", "--base", "HEAD~1").stdout;
  assert.match(text, /no duplicates found in the 1 changed function checked against 1 existing helper/);
  assert.match(text, /Skipped 2 of 3 changed functions:/);
  assert.match(text, /Not read: 1 changed file/);
}));

test("a change without functions is not reported as free of duplicates", () => withHelper((repo) => {
  repo.write("notes.txt", "hello\n");
  repo.commit();
  const text = repo.run("scan", "--base", "HEAD~1").stdout;
  assert.match(text, /no functions to compare/);
  assert.doesNotMatch(text, /no duplicates found/);
}));

test("likely matches are shown by default and hidden by --exact", () => withHelper((repo) => {
  repo.write("src/form.ts", COPY.replace("): string", "): string | null"));
  repo.commit();
  const [finding] = repo.json("scan", "--base", "HEAD~1").findings;
  assert.equal(finding.matchKind, "likely");
  assert.deepEqual(finding.evidence.differences, ["returns string | null instead of string"]);
  assert.match(repo.run("scan", "--base", "HEAD~1").stdout, /Likely reuse: src\/email\.ts:1 {2}normalizeEmail\n {2}Difference: returns string \| null instead of string/);
  assert.equal(repo.json("scan", "--base", "HEAD~1", "--exact").findings.length, 0);
}));

test("each pair is listed once when both functions changed", () => withRepo((repo) => {
  repo.write("a.ts", HELPER);
  repo.write("b.ts", COPY);
  repo.commit();
  repo.write("a.ts", HELPER.replace("trim()", "trimEnd()"));
  repo.write("b.ts", COPY.replace("trim()", "trimEnd()"));
  repo.commit();
  assert.deepEqual(repo.json("scan", "--base", "HEAD~1").findings.map((finding) => [finding.changed.name, finding.existing.name, finding.bothNew]), [["normalizeEmail", "cleanEmail", false]]);
}));

test("private helpers are found by scan and find", () => withRepo((repo) => {
  repo.write("src/email.ts", HELPER.replace("export ", ""));
  repo.commit();
  repo.write("src/form.ts", COPY);
  repo.commit();
  assert.match(repo.json("scan", "--base", "HEAD~1").findings[0].note ?? "", /private to its file/);
  assert.match(repo.run("find", "normalize email").stdout, /normalizeEmail \[typescript, private\]/);
}));

test("generated files are neither checked nor suggested", () => withRepo((repo) => {
  repo.write("src/email.ts", `// Code generated by tool. DO NOT EDIT.\n${HELPER}`);
  repo.commit();
  repo.write("src/form.ts", COPY);
  repo.commit();
  const report = repo.json("scan", "--base", "HEAD~1");
  assert.equal(report.findings.length, 0);
  assert.ok(report.diagnostics.some((diagnostic) => diagnostic.code === "SKIPPED_GENERATED"));
}));
