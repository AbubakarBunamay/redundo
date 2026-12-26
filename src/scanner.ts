import { CONFIG_PATH, DEFAULT_CONFIG, parseConfig, selectPaths } from "./config";
import { assertGitRepository, changedFiles, commitSnapshot, GitError, hasCommits, indexSnapshot, mergeBase, readBlobs, resolveCommit, stagedFiles, type Snapshot } from "./git";
import { HelperIndex } from "./matcher";
import { compareText } from "./order";
import { sortFindings } from "./report";
import { extractSnapshot } from "./source";
import type { ChangedFile, Diagnostic, Finding, FunctionCandidate, MatchKind, ScanConfig, ScanReport } from "./types";

export interface ScanOptions {
  /** Report exact matches only. */
  exact?: boolean;
  /** Also report similar code. */
  near?: boolean;
}

function intersects(fn: { startLine: number; endLine: number }, file: ChangedFile): boolean {
  return file.ranges.some((range) => fn.startLine <= range.endLine && fn.endLine >= range.startLine);
}

/** Identifies a function within its file, so methods with the same name in different classes stay apart. */
function identityOf(fn: FunctionCandidate): string { return `${fn.container}\0${fn.name}`; }

export function loadConfig(cwd: string, snapshot: Snapshot, diagnostics: Diagnostic[]): ScanConfig {
  const objectId = snapshot.get(CONFIG_PATH);
  if (!objectId) return DEFAULT_CONFIG;
  return parseConfig(readBlobs(cwd, [objectId], DEFAULT_CONFIG.maxFileBytes).get(objectId)?.text ?? "", diagnostics);
}

export function errorDiagnostic(error: unknown, fallbackCode: string): Diagnostic {
  return { code: error instanceof GitError ? error.code : fallbackCode, severity: "error", message: error instanceof Error ? error.message : String(error) };
}

function compareSnapshots(cwd: string, report: ScanReport, base: Snapshot, head: Snapshot, changed: ChangedFile[], options: ScanOptions): void {
  const { diagnostics } = report;
  const config = loadConfig(cwd, head, diagnostics);
  // Changed submodules and symbolic links are absent from the snapshot. Unmerged files are kept so they get reported.
  const changedByPath = new Map(changed.filter((file) => head.has(file.path) || file.status === "U").map((file) => [file.path, file]));
  const paths = selectPaths([...new Set([...head.keys(), ...changedByPath.keys()])], config, diagnostics);
  const functions = extractSnapshot(cwd, head, paths, config.maxFileBytes, diagnostics);
  if (diagnostics.some((diagnostic) => diagnostic.code === "SNAPSHOT_READ_ERROR")) report.status = "incomplete";

  // A helper only counts as existing when the baseline had it too. Copies added together are reported as new instead.
  const basePathOf = (path: string): string => changedByPath.get(path)?.oldPath ?? path;
  const changedBasePaths = paths.filter((path) => changedByPath.has(path)).map(basePathOf).filter((path) => base.has(path));
  const baseFunctions = extractSnapshot(cwd, base, changedBasePaths, config.maxFileBytes, []);
  const existing: FunctionCandidate[] = [];
  const added: FunctionCandidate[] = [];
  for (const [path, { functions: found }] of functions) {
    if (!changedByPath.has(path)) { existing.push(...found); continue; }
    const baseNames = new Set(baseFunctions.get(basePathOf(path))?.functions.map(identityOf));
    for (const fn of found) (baseNames.has(identityOf(fn)) ? existing : added).push(fn);
  }

  const { coverage } = report;
  coverage.existingHelpers = existing.filter((fn) => !fn.trivial && !fn.nested).length;
  coverage.unreadFiles = [...changedByPath.keys()].filter((path) => !functions.has(path) || functions.get(path)!.diagnostics.some((diagnostic) => diagnostic.code === "PARSE_FAILED")).length;
  const targets: FunctionCandidate[] = [];
  for (const path of [...changedByPath.keys()].sort(compareText)) {
    const source = functions.get(path);
    const file = changedByPath.get(path)!;
    if (!source) continue;
    const skipped = source.skipped.filter((fn) => intersects(fn, file)).map((fn) => ({ path, name: fn.name, startLine: fn.startLine, reason: fn.reason }));
    for (const fn of source.functions.filter((candidate) => intersects(candidate, file))) {
      if (fn.trivial) skipped.push({ path, name: fn.name, startLine: fn.startLine, reason: "too small to compare" }); else targets.push(fn);
    }
    coverage.skippedFunctions.push(...skipped.sort((left, right) => left.startLine - right.startLine || compareText(left.name, right.name)));
  }
  coverage.checkedFunctions = targets.length;
  coverage.changedFunctions = targets.length + coverage.skippedFunctions.length;

  const established = new HelperIndex(existing);
  const introduced = new HelperIndex(added, true);
  const position = new Map(targets.map((fn, index) => [fn, index]));
  const isNew = new Set(added);
  const reported = new Set<string>();
  for (const target of targets) {
    // Of several copies added together, the first one is the original and the others point at it.
    const earlier = (helper: FunctionCandidate): boolean => (position.get(helper) ?? Infinity) < position.get(target)!;
    const kinds: MatchKind[] = ["exact", ...(options.exact ? [] : ["likely" as const])];
    let finding: Finding | undefined;
    for (const kind of kinds) finding ??= established.find(target, kind) ?? (isNew.has(target) ? introduced.find(target, kind, earlier) : undefined);
    if (options.near) finding ??= established.find(target, "near");
    if (!finding) continue;
    const pair = [finding.changed, finding.existing].map((reference) => `${reference.path}\0${reference.startLine}\0${reference.name}`);
    if (reported.has([pair[1], pair[0]].join("\0"))) continue;
    reported.add(pair.join("\0"));
    report.findings.push(finding);
  }
  sortFindings(report.findings);
}

function runScan(baseline: string, head: string, scan: (report: ScanReport) => void): ScanReport {
  const report: ScanReport = {
    schemaVersion: 2,
    status: "complete",
    baseline: { requested: baseline },
    head: { requested: head },
    diagnostics: [],
    coverage: { changedFunctions: 0, checkedFunctions: 0, existingHelpers: 0, skippedFunctions: [], unreadFiles: 0 },
    findings: [],
  };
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
    compareSnapshots(cwd, report, commitSnapshot(cwd, base), commitSnapshot(cwd, head), changedFiles(cwd, base, head), options);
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
    compareSnapshots(cwd, report, commitSnapshot(cwd, base), indexSnapshot(cwd), stagedFiles(cwd), options);
  });
}
