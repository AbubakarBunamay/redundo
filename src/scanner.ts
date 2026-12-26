import { CONFIG_PATH, DEFAULT_CONFIG, parseConfig, selectPaths } from "./config";
import { assertGitRepository, changedFiles, commitSnapshot, GitError, hasCommits, indexSnapshot, mergeBase, readBlobs, resolveCommit, stagedFiles, type Snapshot } from "./git";
import { findMatches } from "./matcher";
import { canReusePrivateGoHelper, isPrivateGoHelper } from "./languages/go";
import { sortFindings } from "./report";
import { extractSnapshot } from "./source";
import type { ChangedFile, Diagnostic, FunctionCandidate, ScanConfig, ScanReport } from "./types";

export interface ScanOptions { near?: boolean; }

function intersects(fn: FunctionCandidate, file: ChangedFile): boolean {
  return file.ranges.some((range) => fn.startLine <= range.endLine && fn.endLine >= range.startLine);
}

export function loadConfig(cwd: string, snapshot: Snapshot, diagnostics: Diagnostic[]): ScanConfig {
  const objectId = snapshot.get(CONFIG_PATH);
  if (!objectId) return DEFAULT_CONFIG;
  return parseConfig(readBlobs(cwd, [objectId], DEFAULT_CONFIG.maxFileBytes).get(objectId)?.text ?? "", diagnostics);
}

export function errorDiagnostic(error: unknown, fallbackCode: string): Diagnostic {
  return { code: error instanceof GitError ? error.code : fallbackCode, severity: "error", message: error instanceof Error ? error.message : String(error) };
}

function compareSnapshots(cwd: string, report: ScanReport, base: Snapshot, head: Snapshot, changed: ChangedFile[], near: boolean): void {
  const { diagnostics } = report;
  const config = loadConfig(cwd, head, diagnostics);
  // Changed submodules and symbolic links are absent from the snapshot. Unmerged files are kept so they get reported.
  const changedByPath = new Map(changed.filter((file) => head.has(file.path) || file.status === "U").map((file) => [file.path, file]));
  const paths = selectPaths([...new Set([...head.keys(), ...changedByPath.keys()])], config, diagnostics);
  const functions = extractSnapshot(cwd, head, paths, config.maxFileBytes, diagnostics);
  if (diagnostics.some((diagnostic) => diagnostic.code === "SNAPSHOT_READ_ERROR")) report.status = "incomplete";

  // A helper only counts as existing when the baseline had it too, so two functions added together never point at each other.
  const basePathOf = (path: string): string => changedByPath.get(path)?.oldPath ?? path;
  const changedBasePaths = paths.filter((path) => changedByPath.has(path)).map(basePathOf).filter((path) => base.has(path));
  const baseFunctions = extractSnapshot(cwd, base, changedBasePaths, config.maxFileBytes, []);
  const existing: FunctionCandidate[] = [];
  for (const [path, found] of functions) {
    if (!base.has(basePathOf(path))) continue;
    const baseNames = changedByPath.has(path) ? new Set(baseFunctions.get(basePathOf(path))?.map((fn) => fn.name)) : undefined;
    existing.push(...found.filter((fn) => (fn.exported || (config.includePrivateGoHelpers && isPrivateGoHelper(fn))) && (!baseNames || baseNames.has(fn.name))));
  }

  for (const [path, file] of changedByPath) {
    for (const target of functions.get(path)?.filter((fn) => intersects(fn, file)) ?? []) {
      const finding = findMatches(target, existing.filter((candidate) => (candidate.path !== target.path || candidate.name !== target.name) && (candidate.exported || canReusePrivateGoHelper(target, candidate))), near);
      if (finding) report.findings.push(finding);
    }
  }
  sortFindings(report.findings);
}

function runScan(baseline: string, head: string, scan: (report: ScanReport) => void): ScanReport {
  const report: ScanReport = { schemaVersion: 1, status: "complete", baseline: { requested: baseline }, head: { requested: head }, diagnostics: [], findings: [] };
  try { scan(report); }
  catch (error) {
    report.status = "incomplete";
    report.diagnostics.push(errorDiagnostic(error, "SCAN_ERROR"));
  }
  return report;
}

export function scanRepository(cwd: string, requestedBase: string, requestedHead = "HEAD", options: ScanOptions = {}): ScanReport {
  return runScan(requestedBase, requestedHead, (report) => {
    assertGitRepository(cwd);
    const head = resolveCommit(cwd, requestedHead);
    const base = mergeBase(cwd, resolveCommit(cwd, requestedBase), head);
    report.baseline.commit = base;
    report.head.commit = head;
    compareSnapshots(cwd, report, commitSnapshot(cwd, base), commitSnapshot(cwd, head), changedFiles(cwd, base, head), options.near ?? false);
  });
}

export function scanStagedRepository(cwd: string, options: ScanOptions = {}): ScanReport {
  return runScan("HEAD", "INDEX", (report) => {
    assertGitRepository(cwd);
    if (!hasCommits(cwd)) {
      report.diagnostics.push({ code: "NO_COMMITS", severity: "info", message: "This repository has no commits yet, so there are no existing helpers to compare with." });
      return;
    }
    const base = resolveCommit(cwd, "HEAD");
    report.baseline.commit = base;
    compareSnapshots(cwd, report, commitSnapshot(cwd, base), indexSnapshot(cwd), stagedFiles(cwd), options.near ?? false);
  });
}
