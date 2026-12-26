import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const projectRoot = join(__dirname, "../../..");
const cli = join(projectRoot, "dist/src/cli.js");

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function makeRepo(kind: "positive" | "negative"): string {
  const root = mkdtempSync(join(tmpdir(), "redundo-test-"));
  git(root, ["init", "-q"]);
  git(root, ["config", "user.email", "test@example.com"]);
  git(root, ["config", "user.name", "Redundo Test"]);
  const fixture = join(projectRoot, "test/fixtures", kind);
  const baseFiles = ["src/shared/email.ts"];
  for (const path of baseFiles) {
    const source = readFileSync(join(fixture, "base", path));
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), source);
  }
  git(root, ["add", "."]);
  git(root, ["commit", "-qm", "base"]);
  const headRoot = join(fixture, "head");
  const paths = kind === "positive" ? ["src/shared/email.ts", "src/checkout/form.ts"] : ["src/shared/email.ts", "src/checkout/form.ts"];
  for (const path of paths) {
    const source = readFileSync(join(headRoot, path));
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), source);
  }
  git(root, ["add", "."]);
  git(root, ["commit", "-qm", "head"]);
  return root;
}

test("CLI finds a seeded duplicate and keeps diagnostics off JSON stdout", () => {
  const root = makeRepo("positive");
  try {
    const output = execFileSync(process.execPath, [cli, "scan", "--base", "HEAD~1", "--format", "json"], { cwd: root, encoding: "utf8" });
    const report = JSON.parse(output) as { status: string; findings: Array<{ changed: { name: string }; existing: { name: string } }> };
    assert.equal(report.status, "complete");
    assert.equal(report.findings.length, 1);
    assert.equal(report.findings[0].changed.name, "cleanEmail");
    assert.equal(report.findings[0].existing.name, "normalizeEmail");
    const text = execFileSync(process.execPath, [cli, "scan", "--base", "HEAD~1", "--head", "HEAD"], { cwd: root, encoding: "utf8" });
    assert.match(text, /Possible reuse: src\/shared\/email\.ts:1  normalizeEmail/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI ignores a similar helper with different behavior", () => {
  const root = makeRepo("negative");
  try {
    const output = execFileSync(process.execPath, [cli, "scan", "--base", "HEAD~1", "--format", "json"], { cwd: root, encoding: "utf8" });
    const report = JSON.parse(output) as { findings: unknown[] };
    assert.equal(report.findings.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI preserves Python trailing literals in exact match fingerprints", () => {
  const root = mkdtempSync(join(tmpdir(), "redundo-python-literals-"));
  try {
    git(root, ["init", "-q"]);
    git(root, ["config", "user.email", "test@example.com"]);
    git(root, ["config", "user.name", "Redundo Test"]);
    writeFileSync(join(root, "base.py"), "def normalized(s):\n    s = s.strip()\n    return s.lower() + '!'\n");
    git(root, ["add", "."]);
    git(root, ["commit", "-qm", "base"]);
    writeFileSync(join(root, "feature.py"), "def normalized_again(x):\n    x = x.strip()\n    return x.lower() + '!'\n\ndef normalized_different(x):\n    x = x.strip()\n    return x.lower() + '?'\n");
    git(root, ["add", "."]);
    git(root, ["commit", "-qm", "feature"]);
    const output = execFileSync(process.execPath, [cli, "scan", "--base", "HEAD~1", "--format", "json"], { cwd: root, encoding: "utf8" });
    const report = JSON.parse(output) as { status: string; findings: Array<{ matchKind: string; changed: { name: string }; existing: { name: string } }> };
    assert.equal(report.status, "complete");
    assert.deepEqual(report.findings.map((finding) => [finding.matchKind, finding.changed.name, finding.existing.name]), [["exact", "normalized_again", "normalized"]]);
    assert.equal(git(root, ["status", "--porcelain"]), "");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI reports a useful error outside Git", () => {
  const root = mkdtempSync(join(tmpdir(), "redundo-no-git-"));
  try {
    assert.throws(() => execFileSync(process.execPath, [cli, "scan", "--base", "main"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI reports missing history with recovery guidance", () => {
  const root = makeRepo("positive");
  try {
    assert.throws(
      () => execFileSync(process.execPath, [cli, "scan", "--base", "does-not-exist", "--format", "json"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }),
      (error: unknown) => error instanceof Error && /fetch-depth: 0/.test(String((error as NodeJS.ErrnoException & { stderr?: Buffer }).stderr ?? error)),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CLI works from a repository subdirectory", () => {
  const root = makeRepo("positive");
  try {
    const output = execFileSync(process.execPath, [cli, "scan", "--base", "HEAD~1", "--format", "json"], {
      cwd: join(root, "src/checkout"),
      encoding: "utf8",
    });
    const report = JSON.parse(output) as { status: string; findings: unknown[] };
    assert.equal(report.status, "complete");
    assert.equal(report.findings.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("staged scan compares the index without reading unstaged content", () => {
  const root = makeRepo("positive");
  try {
    writeFileSync(join(root, "src/shared/email.ts"), `${readFileSync(join(root, "src/shared/email.ts"), "utf8")}\nexport function normalizePhone(value: string): string { return value.trim().toLowerCase().replace(\" \", \"\"); }\n`);
    git(root, ["add", "src/shared/email.ts"]);
    git(root, ["commit", "-qm", "add shared helper"]);
    writeFileSync(join(root, "src/checkout/phone.ts"), "export function cleanPhone(input: string): string { return input.trim().toLowerCase().replace(\" \", \"\"); }\n");
    git(root, ["add", "src/checkout/phone.ts"]);
    writeFileSync(join(root, "src/checkout/phone.ts"), "export function cleanPhone(input: string): string { return input.trim(); }\n");
    const output = execFileSync(process.execPath, [cli, "scan", "--staged", "--format", "json"], { cwd: root, encoding: "utf8" });
    const report = JSON.parse(output) as { status: string; findings: Array<{ changed: { name: string }; existing: { name: string } }> };
    assert.equal(report.status, "complete");
    assert.equal(report.findings.length, 1);
    assert.equal(report.findings[0].changed.name, "cleanPhone");
    assert.equal(report.findings[0].existing.name, "normalizePhone");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("find ranks an existing helper by name and path terms", () => {
  const root = makeRepo("positive");
  try {
    const output = execFileSync(process.execPath, [cli, "find", "normalize", "email", "--format", "json"], { cwd: root, encoding: "utf8" });
    const report = JSON.parse(output) as { status: string; results: Array<{ name: string; path: string; score: number }> };
    assert.equal(report.status, "complete");
    assert.equal(report.results[0].name, "normalizeEmail");
    assert.match(report.results[0].path, /shared\/email\.ts$/);
    assert.ok(report.results[0].score > 0.5);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("near matching is opt-in at the CLI", () => {
  const root = makeRepo("positive");
  try {
    writeFileSync(join(root, "src/checkout/form.ts"), "export function cleanEmail(input: string): string { return input.trim().toLowerCase().replace(\" \", \"\"); }\n\nexport function validateEmail(input: string): boolean { return input.includes(\"@\"); }\n");
    git(root, ["add", "src/checkout/form.ts"]);
    git(root, ["commit", "-qm", "near duplicate"]);
    const exact = JSON.parse(execFileSync(process.execPath, [cli, "scan", "--base", "HEAD~1", "--format", "json"], { cwd: root, encoding: "utf8" })) as { findings: unknown[] };
    assert.equal(exact.findings.length, 0);
    const near = JSON.parse(execFileSync(process.execPath, [cli, "scan", "--base", "HEAD~1", "--near", "--format", "json"], { cwd: root, encoding: "utf8" })) as { findings: Array<{ matchKind: string }> };
    assert.equal(near.findings.length, 1);
    assert.equal(near.findings[0].matchKind, "near");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
