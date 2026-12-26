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
  findings: Array<{ changed: { name: string; path: string }; existing: { name: string } }>;
  results: Array<{ name: string; score: number; reason: string }>;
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

test("two helpers added together do not point at each other", () => withRepo((repo) => {
  repo.write("a.ts", "export const one = 1;\n");
  repo.write("b.ts", "export const two = 2;\n");
  repo.commit();
  repo.write("a.ts", HELPER);
  repo.write("b.ts", COPY);
  repo.commit();
  assert.equal(repo.json("scan", "--base", "HEAD~1").findings.length, 0);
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
  assert.deepEqual(repo.json("find", "email", "normalize").results[0], { language: "typescript", path: "src/email.ts", name: "normalizeEmail", startLine: 1, endLine: 3, score: 1, reason: "name" });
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
  for (const args of [[], ["nope"], ["scan", "--staged", "--ref", "x"], ["find", "x", "--near"], ["find", "x", "--staged", "--ref", "HEAD"], ["scan", "--staged", "--head", "HEAD"], ["scan", "--staged=1"], ["scan", "-x"]]) {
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

test("package-local Go helpers are opt-in and scoped to the same package", () => withRepo((repo) => {
  repo.write("pkg/base.go", "package sample\nfunc normalizePrivate(v int) int { return (v + 3) * 7 }\n");
  repo.write("pkg/base_test.go", "package sample\nfunc testOnly(v int) int { return (v + 9) * 11 }\n");
  repo.commit();
  repo.write("pkg/new.go", "package sample\nfunc duplicate(v int) int { return (v + 3) * 7 }\nfunc cannotUseTest(v int) int { return (v + 9) * 11 }\nfunc different(v int) int { return (v + 4) * 7 }\n");
  repo.write("other/new.go", "package sample\nfunc otherPackage(v int) int { return (v + 3) * 7 }\n");
  repo.write("pkg/external_test.go", "package sample_test\nfunc externalTest(v int) int { return (v + 3) * 7 }\n");
  repo.write("pkg/new_test.go", "package sample\nfunc samePackageTest(v int) int { return (v + 9) * 11 }\n");
  repo.git("add", ".");
  assert.equal(repo.json("scan", "--staged").findings.length, 0);
  assert.equal(repo.json("find", "normalize private", "--staged").results.length, 0);

  repo.write(".redundo.json", '{"includePrivateGoHelpers":true}');
  repo.git("add", ".");
  const expected = [["duplicate", "normalizePrivate"], ["samePackageTest", "testOnly"]];
  const findings = () => repo.json("scan", "--staged").findings.map((f) => [f.changed.name, f.existing.name]);
  assert.deepEqual(findings(), expected);
  const results = repo.json("find", "normalize private", "--staged").results;
  assert.equal(results[0].name, "normalizePrivate");
  assert.match(results[0].reason, /package-local/);
  repo.commit();
  assert.deepEqual(repo.json("scan", "--base", "HEAD~1").findings.map((f) => [f.changed.name, f.existing.name]), expected);
}));

test("invalid private Go helper configuration preserves the default", () => withRepo((repo) => {
  repo.write("base.go", "package sample\nfunc internal(v int) int { return (v + 3) * 7 }\n");
  repo.commit();
  repo.write("new.go", "package sample\nfunc duplicate(v int) int { return (v + 3) * 7 }\n");
  repo.write(".redundo.json", '{"includePrivateGoHelpers":"true"}');
  repo.git("add", ".");
  const result = repo.json("scan", "--staged");
  assert.equal(result.findings.length, 0);
  assert.ok(result.diagnostics.some((d) => d.code === "INVALID_CONFIG"));
}));

test("private Go methods preserve receiver identity and exclude special names", () => withRepo((repo) => {
  repo.write(".redundo.json", '{"includePrivateGoHelpers":true}');
  repo.write("base.go", "package sample\ntype Service struct { n int }\nfunc (s *Service) calculate(v int) int { return s.n + v * 3 }\nfunc init() { a := 7; _ = a }\nfunc main() { a := 8; _ = a }\n");
  repo.commit();
  repo.write("new.go", "package sample\ntype Other struct { n int }\nfunc (s *Service) compute(v int) int { return s.n + v * 3 }\nfunc (s *Other) compute(v int) int { return s.n + v * 3 }\n");
  repo.commit();
  assert.deepEqual(repo.json("scan", "--base", "HEAD~1").findings.map((f) => [f.changed.name, f.existing.name]), [["compute", "calculate"]]);
  assert.ok(!repo.json("find", "init main").results.some((r) => ["init", "main", "_"].includes(r.name)));
}));
