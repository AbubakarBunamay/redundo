import { assertGitRepository, changedFiles, listIndexPaths, listSnapshotPaths, mergeBase, readIndexSnapshot, readSnapshot, resolveCommit, stagedFiles } from "./git";
import { extractSource, languageForPath } from "./languages";
import { findMatches } from "./matcher";
import { sortFindings } from "./report";
import type { Diagnostic, FunctionCandidate, ScanConfig, ScanReport, SourceFile } from "./types";
import type { ChangedFile } from "./types";

const DEFAULT_CONFIG: ScanConfig = {
  excludedPaths: ["node_modules/", "vendor/", "dist/", "build/", "coverage/", ".git/", ".generated."],
  maxFileBytes: 512 * 1024,
};

function matchesExcluded(path: string, excludedPaths: string[]): boolean {
  return excludedPaths.some((pattern) => pattern.endsWith("/") ? path.split("/").includes(pattern.slice(0, -1)) : path.includes(pattern));
}

function configFromSource(configFile: SourceFile | undefined, diagnostics: Diagnostic[]): ScanConfig {
  if (!configFile) return DEFAULT_CONFIG;
  try {
    const parsed = JSON.parse(configFile.text) as Partial<ScanConfig>;
    return {
      excludedPaths: Array.isArray(parsed.excludedPaths) && parsed.excludedPaths.every((value) => typeof value === "string") ? parsed.excludedPaths : DEFAULT_CONFIG.excludedPaths,
      maxFileBytes: typeof parsed.maxFileBytes === "number" && parsed.maxFileBytes > 0 && parsed.maxFileBytes <= 10 * 1024 * 1024 ? parsed.maxFileBytes : DEFAULT_CONFIG.maxFileBytes,
    };
  } catch {
    diagnostics.push({ code: "INVALID_CONFIG", severity: "warning", path: ".redundo.json", message: "Could not parse .redundo.json; using defaults." });
    return DEFAULT_CONFIG;
  }
}

function isSupportedPath(path: string): boolean { return languageForPath(path) !== undefined; }

function intersects(fn: FunctionCandidate, ranges: Array<{ startLine: number; endLine: number }>): boolean {
  return ranges.some((range) => fn.startLine <= range.endLine && fn.endLine >= range.startLine);
}

interface SnapshotScanOptions {
  baselineRequested: string;
  baselineCommit: string;
  headRequested: string;
  headCommit?: string;
  listHeadPaths: () => string[];
  readHead: (path: string) => SourceFile | undefined;
  listBasePaths: () => string[];
  changed: ChangedFile[];
  config: ScanConfig;
  near: boolean;
}

function scanSnapshots(options: SnapshotScanOptions): ScanReport {
  const diagnostics: Diagnostic[] = [];
  const report: ScanReport = {
    schemaVersion: 1,
    status: "complete",
    baseline: { requested: options.baselineRequested, commit: options.baselineCommit },
    head: { requested: options.headRequested, ...(options.headCommit ? { commit: options.headCommit } : {}) },
    diagnostics,
    findings: [],
  };
  const headPaths = options.listHeadPaths().filter(isSupportedPath).sort();
  const basePaths = new Set(options.listBasePaths());
  const renameMap = new Map(options.changed.filter((file) => file.oldPath).map((file) => [file.path, file.oldPath!]));
  const existingFunctions: FunctionCandidate[] = [];

  const extract = (source: SourceFile): FunctionCandidate[] => {
    if (Buffer.byteLength(source.text, "utf8") > options.config.maxFileBytes) {
      diagnostics.push({ code: "FILE_TOO_LARGE", severity: "warning", path: source.path, message: `Skipped because it exceeds the ${options.config.maxFileBytes}-byte source limit.` });
      return [];
    }
    const result = extractSource(source.path, source.text);
    diagnostics.push(...result.diagnostics);
    return result.functions;
  };

  for (const path of headPaths) {
    if (matchesExcluded(path, options.config.excludedPaths)) {
      diagnostics.push({ code: "SKIPPED_PATH", severity: "info", path, message: "Skipped by configured generated or vendored path rules." });
      continue;
    }
    const baselinePath = renameMap.get(path) ?? path;
    if (!basePaths.has(baselinePath)) continue;
    const source = options.readHead(path);
    if (!source) {
      diagnostics.push({ code: "SNAPSHOT_READ_ERROR", severity: "error", path, message: "Could not read the head snapshot." });
      report.status = "incomplete";
      continue;
    }
    existingFunctions.push(...extract(source).filter((fn) => fn.exported));
  }

  for (const file of options.changed.filter((entry) => entry.status !== "D" && isSupportedPath(entry.path))) {
    if (matchesExcluded(file.path, options.config.excludedPaths)) continue;
    const source = options.readHead(file.path);
    if (!source) {
      diagnostics.push({ code: "SNAPSHOT_READ_ERROR", severity: "error", path: file.path, message: "Could not read the head snapshot." });
      report.status = "incomplete";
      continue;
    }
    const targets = extract(source).filter((fn) => intersects(fn, file.ranges));
    for (const target of targets) {
      const candidates = existingFunctions.filter((candidate) => !(candidate.path === target.path && candidate.name === target.name));
      const finding = findMatches(target, candidates, options.near);
      if (finding) report.findings.push(finding);
    }
  }
  sortFindings(report.findings);
  return report;
}

export interface ScanOptions { near?: boolean; }

export function scanRepository(cwd: string, requestedBase: string, requestedHead = "HEAD", options: ScanOptions = {}): ScanReport {
  const diagnostics: Diagnostic[] = [];
  const report: ScanReport = { schemaVersion: 1, status: "complete", baseline: { requested: requestedBase }, head: { requested: requestedHead }, diagnostics, findings: [] };
  try {
    assertGitRepository(cwd);
    const headCommit = resolveCommit(cwd, requestedHead);
    const requestedBaseCommit = resolveCommit(cwd, requestedBase);
    const baselineCommit = mergeBase(cwd, requestedBaseCommit, headCommit);
    const config = configFromSource(readSnapshot(cwd, headCommit, ".redundo.json"), diagnostics);
    return scanSnapshots({
      baselineRequested: requestedBase,
      baselineCommit,
      headRequested: requestedHead,
      headCommit,
      listHeadPaths: () => listSnapshotPaths(cwd, headCommit),
      readHead: (path) => readSnapshot(cwd, headCommit, path),
      listBasePaths: () => listSnapshotPaths(cwd, baselineCommit),
      changed: changedFiles(cwd, baselineCommit, headCommit),
      config,
      near: options.near ?? false,
    });
  } catch (error) {
    report.status = "incomplete";
    diagnostics.push({ code: error instanceof Error && "code" in error ? String((error as Error & { code?: string }).code) : "SCAN_ERROR", severity: "error", message: error instanceof Error ? error.message : String(error) });
    return report;
  }
}

export function scanStagedRepository(cwd: string, options: ScanOptions = {}): ScanReport {
  const diagnostics: Diagnostic[] = [];
  const report: ScanReport = { schemaVersion: 1, status: "complete", baseline: { requested: "HEAD" }, head: { requested: "INDEX" }, diagnostics, findings: [] };
  try {
    assertGitRepository(cwd);
    const baselineCommit = resolveCommit(cwd, "HEAD");
    const config = configFromSource(readIndexSnapshot(cwd, ".redundo.json"), diagnostics);
    return scanSnapshots({
      baselineRequested: "HEAD",
      baselineCommit,
      headRequested: "INDEX",
      listHeadPaths: () => listIndexPaths(cwd),
      readHead: (path) => readIndexSnapshot(cwd, path),
      listBasePaths: () => listSnapshotPaths(cwd, baselineCommit),
      changed: stagedFiles(cwd),
      config,
      near: options.near ?? false,
    });
  } catch (error) {
    report.status = "incomplete";
    diagnostics.push({ code: error instanceof Error && "code" in error ? String((error as Error & { code?: string }).code) : "SCAN_ERROR", severity: "error", message: error instanceof Error ? error.message : String(error) });
    return report;
  }
}
