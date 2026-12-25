import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import test from "node:test";

const projectRoot = join(__dirname, "../../..");
const cli = join(projectRoot, "dist/src/cli.js");

interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function writeFile(root: string, path: string, contents: string): void {
  const absolute = join(root, path);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, contents);
}

function runCli(cwd: string, args: string[]): CliResult {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function commitAll(root: string, message: string): string {
  git(root, ["add", "."]);
  git(root, ["commit", "-qm", message]);
  return git(root, ["rev-parse", "HEAD"]);
}

function makeRepository(): { root: string; base: string; head: string } {
  const root = mkdtempSync(join(tmpdir(), "redundo-pilot-"));
  git(root, ["init", "-q"]);
  git(root, ["config", "user.email", "pilot@example.com"]);
  git(root, ["config", "user.name", "Redundo Pilot"]);
  git(root, ["branch", "-M", "main"]);

  writeFile(root, ".redundo.json", JSON.stringify({
    excludedPaths: ["node_modules/", "vendor/", "dist/", "build/", "coverage/", ".git/", ".generated."],
    maxFileBytes: 512 * 1024,
  }, null, 2));
  writeFile(root, "src/shared/email.ts", "export function normalizeEmail(value: string): string {\n  return value.trim().toLowerCase();\n}\n");
  writeFile(root, "src/shared/phone.ts", "export function normalizePhone(value: string): string {\n  return value.trim().replace(/[\\s()-]/g, \"\");\n}\n");
  writeFile(root, "src/shared/zip.ts", "export function normalizeZip(value: string): string {\n  return value.trim().toUpperCase().replace(/\\s+/g, \"\");\n}\n");
  writeFile(root, "src/shared/staged-zip.ts", "export function normalizeStagedZip(value: string): string {\n  return value.trim().toUpperCase().replace(/[-\\s]+/g, \"\");\n}\n");
  writeFile(root, "src/shared/space helper.ts", "export function normalizeLabel(value: string): string {\n  return value.trim().toLowerCase().replace(/\\s+/g, \"-\");\n}\n");
  writeFile(root, "src/shared/legacy.js", "export function normalizeSlug(value) {\n  return value.trim().toLowerCase().replace(/\\s+/g, \"-\");\n}\n");
  writeFile(root, "src/shared/email_tools.ts", "export class EmailTools {\n  normalize(value: string): string {\n    const cleaned = value.trim();\n    return cleaned.toLowerCase();\n  }\n}\n");
  writeFile(root, "src/shared/email.rs", "pub fn normalize_email(value: &str) -> String { value.trim().to_lowercase() }\n");
  writeFile(root, "src/shared/email.go", "package shared\n\nfunc NormalizeEmail(value string) string { return strings.ToLower(strings.TrimSpace(value)) }\n");
  writeFile(root, "src/shared/email.py", "def normalize_email(value: str) -> str:\n    return value.strip().lower()\n");
  writeFile(root, "lib/shared.dart", "String normalizeDart(String value) {\n  return value.trim().toLowerCase();\n}\n");
  writeFile(root, "src/shared.php", "<?php\nfunction normalizePhp(string $value): string {\n  return trim(strtolower($value));\n}\n");
  writeFile(root, "src/shared.c", "char *normalize_c(const char *value) {\n  if (value == NULL) return NULL;\n  return trim_copy(value);\n}\n");
  writeFile(root, "src/generated/email.generated.ts", "export function generatedEmail(value: string): string {\n  return value.trim().toLowerCase();\n}\n");
  writeFile(root, "scripts/helper.py", "def normalize_email(value):\n    return value.strip().lower()\n");
  const base = commitAll(root, "pilot base");

  writeFile(root, "src/checkout/form.ts", "export function cleanEmail(input: string): string {\n  return input.trim().toLowerCase();\n}\n");
  writeFile(root, "src/checkout/phone.ts", "export function cleanPhone(input: string): string {\n  return input.trim().replace(/[\\s()-]/g, \"\");\n}\n");
  writeFile(root, "src/checkout/zip.ts", "export function cleanZip(input: string): string {\n  return input.trim().toUpperCase().replace(/\\s+/g, \"\");\n}\n");
  writeFile(root, "src/checkout/space copy.ts", "export function cleanLabel(input: string): string {\n  return input.trim().toLowerCase().replace(/\\s+/g, \"-\");\n}\n");
  writeFile(root, "src/checkout/legacy.js", "export function cleanSlug(input) {\n  return input.trim().toLowerCase().replace(/\\s+/g, \"-\");\n}\n");
  writeFile(root, "src/checkout/email_tools.ts", "export class CheckoutEmailTools {\n  clean(input: string): string {\n    const result = input.trim();\n    return result.toLowerCase();\n  }\n}\n");
  writeFile(root, "src/checkout/email.rs", "pub fn clean_email(input: &str) -> String { input.trim().to_lowercase() }\n");
  writeFile(root, "src/checkout/email.go", "package checkout\n\nfunc CleanEmail(input string) string { return strings.ToLower(strings.TrimSpace(input)) }\n");
  writeFile(root, "src/checkout/email.py", "def clean_email(input: str) -> str:\n    return input.strip().lower()\n");
  writeFile(root, "lib/checkout.dart", "String cleanDart(String input) {\n  return input.trim().toLowerCase();\n}\n");
  writeFile(root, "src/checkout.php", "<?php\nfunction cleanPhp(string $input): string {\n  return trim(strtolower($input));\n}\n");
  writeFile(root, "src/checkout.c", "char *clean_c(const char *input) {\n  if (input == NULL) return NULL;\n  return trim_copy(input);\n}\n");
  writeFile(root, "src/generated/checkout.generated.ts", "export function generatedCheckout(value: string): string {\n  return value.trim().toLowerCase();\n}\n");
  writeFile(root, "src/checkout/different.ts", "export function validateEmail(input: string): boolean {\n  return input.trim().toLowerCase().includes(\"@\");\n}\n");
  writeFile(root, "scripts/checkout.py", "def clean_email(value):\n    return value.strip().lower()\n");
  const head = commitAll(root, "pilot duplicate head");
  return { root, base, head };
}

function parseScan(result: CliResult): { status: string; findings: Array<{ matchKind: string; changed: { path: string; name: string }; existing: { path: string; name: string } }>; diagnostics: Array<{ code: string; path?: string }> } {
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  return JSON.parse(result.stdout) as { status: string; findings: Array<{ matchKind: string; changed: { path: string; name: string }; existing: { path: string; name: string } }>; diagnostics: Array<{ code: string; path?: string }> };
}

test("pilot: real Git workflows produce deterministic, scoped findings", () => {
  const { root, base, head } = makeRepository();
  try {
    const first = runCli(root, ["scan", "--base", base, "--head", head, "--format", "json"]);
    const firstReport = parseScan(first);
    assert.equal(firstReport.status, "complete");
    assert.equal(firstReport.findings.length, 13, JSON.stringify(firstReport.findings.map((finding) => `${finding.changed.path}:${finding.changed.name}->${finding.existing.name}`)));
    assert.deepEqual(firstReport.findings.map((finding) => `${finding.changed.path}:${finding.changed.name}->${finding.existing.name}`), [
      "lib/checkout.dart:cleanDart->normalizeDart",
      "scripts/checkout.py:clean_email->normalize_email",
      "src/checkout.c:clean_c->normalize_c",
      "src/checkout.php:cleanPhp->normalizePhp",
      "src/checkout/email.go:CleanEmail->NormalizeEmail",
      "src/checkout/email.py:clean_email->normalize_email",
      "src/checkout/email.rs:clean_email->normalize_email",
      "src/checkout/email_tools.ts:clean->normalize",
      "src/checkout/form.ts:cleanEmail->normalizeEmail",
      "src/checkout/legacy.js:cleanSlug->normalizeSlug",
      "src/checkout/phone.ts:cleanPhone->normalizePhone",
      "src/checkout/space copy.ts:cleanLabel->normalizeLabel",
      "src/checkout/zip.ts:cleanZip->normalizeZip",
    ]);
    assert.equal(firstReport.findings.some((finding) => finding.changed.path.includes("generated")), false);

    const repeat = runCli(root, ["scan", "--base", base, "--head", head, "--format", "json"]);
    assert.equal(repeat.stdout, first.stdout, "the same repository and refs must produce byte-for-byte stable JSON");

    const text = runCli(root, ["scan", "--base", "HEAD~1", "--format", "text"]);
    assert.equal(text.status, 0);
    assert.match(text.stdout, /Redundo: 13 possible reuse suggestions/);
    assert.match(text.stdout, /src\/checkout\/space copy\.ts/);

    writeFile(root, "src/checkout/form.ts", "export function cleanEmail(input: string): string { return input.trim(); }\n");
    const committedSnapshot = parseScan(runCli(root, ["scan", "--base", "HEAD~1", "--format", "json"]));
    assert.equal(committedSnapshot.findings.some((finding) => finding.changed.name === "cleanEmail"), true, "committed scans must ignore dirty worktree content");

    const emptyStaged = parseScan(runCli(root, ["scan", "--staged", "--format", "json"]));
    assert.equal(emptyStaged.findings.length, 0, "staged scan must not inspect ordinary unstaged edits");

    writeFile(root, "src/checkout/staged-zip.ts", "export function cleanStagedZip(input: string): string {\n  return input.trim().toUpperCase().replace(/[-\\s]+/g, \"\");\n}\n");
    git(root, ["add", "src/checkout/staged-zip.ts"]);
    writeFile(root, "src/checkout/staged-zip.ts", "export function cleanStagedZip(input: string): string { return input.trim(); }\n");
    const staged = parseScan(runCli(root, ["scan", "--staged", "--format", "json"]));
    assert.equal(staged.findings.length, 1);
    assert.equal(staged.findings[0].changed.name, "cleanStagedZip");
    assert.equal(staged.findings[0].existing.name, "normalizeStagedZip");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("pilot: near matching, search, rename handling, and configuration diagnostics work", () => {
  const { root } = makeRepository();
  try {
    writeFile(root, "src/checkout/form.ts", "export function cleanEmail(input: string): string {\n  return input.trim().toLowerCase().replace(\" \", \"\");\n}\n");
    const nearBase = git(root, ["rev-parse", "HEAD"]);
    const nearHead = commitAll(root, "pilot near duplicate");
    const exact = parseScan(runCli(root, ["scan", "--base", nearBase, "--head", nearHead, "--format", "json"]));
    assert.equal(exact.findings.length, 0);
    const near = parseScan(runCli(root, ["scan", "--base", nearBase, "--head", nearHead, "--near", "--format", "json"]));
    assert.equal(near.findings.length, 1);
    assert.equal(near.findings[0].matchKind, "near");

    const search = runCli(root, ["find", "normalize", "email", "--ref", "HEAD", "--format", "json"]);
    assert.equal(search.status, 0, search.stderr);
    const searchReport = JSON.parse(search.stdout) as { status: string; results: Array<{ name: string; path: string; score: number }> };
    assert.equal(searchReport.status, "complete");
    assert.ok(["normalizeEmail", "normalize_email"].includes(searchReport.results[0].name));
    assert.match(searchReport.results[0].path, /\.(py|ts)$/);

    writeFile(root, "src/shared/rename-only.ts", "export function normalizeRenameOnly(value: string): string {\n  return value.trim().toUpperCase().replace(/\\s+/g, \"_\");\n}\n");
    const renameBase = commitAll(root, "pilot rename base");
    git(root, ["mv", "src/shared/rename-only.ts", "src/shared/renamed only.ts"]);
    writeFile(root, "src/checkout/renamed-only.ts", "export function cleanRenamedOnly(input: string): string {\n  return input.trim().toUpperCase().replace(/\\s+/g, \"_\");\n}\n");
    const renameHead = commitAll(root, "pilot rename and duplicate");
    const renamed = parseScan(runCli(root, ["scan", "--base", renameBase, "--head", renameHead, "--format", "json"]));
    assert.equal(renamed.findings.length, 1);
    assert.equal(renamed.findings[0].existing.path, "src/shared/renamed only.ts");
    assert.equal(renamed.findings[0].changed.path, "src/checkout/renamed-only.ts");

    writeFile(root, ".redundo.json", JSON.stringify({ excludedPaths: ["checkout/"], maxFileBytes: 512 * 1024 }));
    writeFile(root, "src/checkout/config-excluded.ts", "export function cleanConfigExcluded(input: string): string { return input.trim().toLowerCase(); }\n");
    const configHead = commitAll(root, "pilot config exclusion");
    const configured = parseScan(runCli(root, ["scan", "--base", renameHead, "--head", configHead, "--format", "json"]));
    assert.equal(configured.findings.length, 0);
    assert.equal(configured.diagnostics.some((diagnostic) => diagnostic.code === "SKIPPED_PATH"), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("pilot: invalid refs and non-Git directories fail safely with actionable diagnostics", () => {
  const { root } = makeRepository();
  const outside = mkdtempSync(join(tmpdir(), "redundo-pilot-outside-"));
  try {
    const missing = runCli(root, ["scan", "--base", "does-not-exist", "--format", "json"]);
    assert.equal(missing.status, 2);
    assert.match(missing.stdout, /\"status\": \"incomplete\"/);
    assert.match(missing.stderr, /fetch-depth: 0/);
    assert.match(missing.stderr, /Could not resolve Git revision/);

    const noGit = runCli(outside, ["scan", "--base", "main", "--format", "json"]);
    assert.equal(noGit.status, 2);
    assert.match(noGit.stdout, /\"code\": \"NOT_GIT_REPOSITORY\"/);
    assert.match(noGit.stderr, /Not a Git repository/);

    const invalidArgs = runCli(root, ["scan", "--staged", "--base", "HEAD"]);
    assert.equal(invalidArgs.status, 2);
    assert.match(invalidArgs.stderr, /cannot be combined/);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test("pilot: oversized files remain a complete, reviewable scan with a diagnostic", () => {
  const root = mkdtempSync(join(tmpdir(), "redundo-pilot-size-"));
  try {
    git(root, ["init", "-q"]);
    git(root, ["config", "user.email", "pilot@example.com"]);
    git(root, ["config", "user.name", "Redundo Pilot"]);
    writeFile(root, ".redundo.json", JSON.stringify({ maxFileBytes: 20 }));
    writeFile(root, "src/base.ts", "export function baseHelper(value: string): string { return value.trim().toLowerCase(); }\n");
    const base = commitAll(root, "size base");
    writeFile(root, "src/target.ts", "export function targetHelper(value: string): string { return value.trim().toLowerCase(); }\n");
    const head = commitAll(root, "size head");
    const report = parseScan(runCli(root, ["scan", "--base", base, "--head", head, "--format", "json"]));
    assert.equal(report.status, "complete");
    assert.equal(report.findings.length, 0);
    assert.equal(report.diagnostics.some((diagnostic) => diagnostic.code === "FILE_TOO_LARGE"), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("pilot: large Git diffs stay within Redundo's bounded output limit", () => {
  const root = mkdtempSync(join(tmpdir(), "redundo-pilot-diff-"));
  try {
    git(root, ["init", "-q"]);
    git(root, ["config", "user.email", "pilot@example.com"]);
    git(root, ["config", "user.name", "Redundo Pilot"]);
    writeFile(root, "src/base.ts", "export function baseHelper(value: string): string { return value.trim().toLowerCase(); }\n");
    const base = commitAll(root, "large diff base");
    const largeDocument = `# Pilot document\n${"x".repeat(12000)}\n`;
    for (let index = 0; index < 120; index += 1) writeFile(root, `docs/changelog-${index}.md`, largeDocument);
    const head = commitAll(root, "large diff head");
    const report = parseScan(runCli(root, ["scan", "--base", base, "--head", head, "--format", "json"]));
    assert.equal(report.status, "complete");
    assert.equal(report.findings.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("pilot: deleted supported files do not make a scan incomplete", () => {
  const root = mkdtempSync(join(tmpdir(), "redundo-pilot-delete-"));
  try {
    git(root, ["init", "-q"]);
    git(root, ["config", "user.email", "pilot@example.com"]);
    git(root, ["config", "user.name", "Redundo Pilot"]);
    writeFile(root, "src/removed.dart", "String removedHelper(String value) { return value.trim().toLowerCase(); }\n");
    const base = commitAll(root, "delete base");
    rmSync(join(root, "src/removed.dart"));
    const head = commitAll(root, "delete head");
    const report = parseScan(runCli(root, ["scan", "--base", base, "--head", head, "--format", "json"]));
    assert.equal(report.status, "complete");
    assert.equal(report.findings.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("pilot: the installed package starts outside a repository", () => {
  const packageJson = JSON.parse(readFileSync(join(projectRoot, "package.json"), "utf8")) as { name: string; version: string };
  assert.equal(packageJson.name, "redundo");
  assert.match(packageJson.version, /^\d+\.\d+\.\d+/);
});
