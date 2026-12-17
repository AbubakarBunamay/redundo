#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { scanRepository } from "../scanner";

interface Case { caseId: string; kind: string; base: string; head: string; eligibleTarget: string; expectedHelper: string; expectedResult: string; }

function option(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
}

function main(): number {
  const argv = process.argv.slice(2);
  const manifestPath = resolve(option(argv, "--manifest") ?? "evaluation/cases.json");
  const repo = option(argv, "--repo");
  const cases = JSON.parse(readFileSync(manifestPath, "utf8")) as Case[];
  if (!repo) {
    process.stdout.write(JSON.stringify({ status: "pending", manifest: manifestPath, cases: cases.length, message: "No pilot repository supplied; labels were not replayed." }, null, 2) + "\n");
    process.stderr.write("redundo evaluation: supply --repo with an authorized labeled repository; pending is not a passing gate.\n");
    return 2;
  }
  const results = cases.map((item) => {
    if (!["positive", "negative", "near"].includes(item.kind)) return { caseId: item.caseId, status: "skipped", reason: "Manifest-only case kind" };
    const report = scanRepository(resolve(repo), item.base, item.head, { near: item.kind === "near" });
    const expectedFinding = item.expectedResult === "finding" || item.expectedResult === "near-only";
    const found = report.findings.some((finding) => `${finding.changed.path}:${finding.changed.name}` === item.eligibleTarget && `${finding.existing.path}:${finding.existing.name}` === item.expectedHelper && (item.kind !== "near" || finding.matchKind === "near"));
    return { caseId: item.caseId, status: report.status === "complete" && found === expectedFinding ? "pass" : "fail", findings: report.findings.length, diagnostics: report.diagnostics.length };
  });
  const failed = results.filter((result) => result.status === "fail").length;
  process.stdout.write(JSON.stringify({ status: failed === 0 ? "pass" : "fail", manifest: manifestPath, repo: resolve(repo), results }, null, 2) + "\n");
  return failed === 0 ? 0 : 1;
}

if (require.main === module) process.exitCode = main();
