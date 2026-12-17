import { assertGitRepository, listIndexPaths, listSnapshotPaths, readIndexSnapshot, readSnapshot, resolveCommit } from "./git";
import { extractSource, languageForPath } from "./languages";
import type { Diagnostic, FindReport, FunctionCandidate, SearchResult } from "./types";

const DEFAULT_EXCLUDED = ["node_modules/", "vendor/", "dist/", "build/", "coverage/", ".git/", ".generated."];

function tokens(value: string): string[] { return value.toLowerCase().split(/[^a-z0-9_$]+/).filter(Boolean); }

function rank(candidate: FunctionCandidate, queryTokens: string[]): { score: number; reason: string } {
  const nameTokens = tokens(candidate.name);
  const pathTokens = tokens(candidate.path);
  const bodyTokens = tokens(`${candidate.normalizedBody} ${candidate.signature}`);
  let score = 0;
  const reasons: string[] = [];
  for (const token of queryTokens) {
    if (nameTokens.includes(token)) { score += 0.6; reasons.push("name"); }
    else if (nameTokens.some((name) => name.includes(token) || token.includes(name))) { score += 0.4; reasons.push("name variant"); }
    else if (pathTokens.includes(token)) { score += 0.3; reasons.push("path"); }
    else if (bodyTokens.includes(token)) { score += 0.1; reasons.push("implementation"); }
  }
  const normalized = Math.min(1, score / Math.max(queryTokens.length * 0.6, 0.6));
  return { score: normalized, reason: [...new Set(reasons)].join(", ") || "supported helper" };
}

function isExcluded(path: string, excluded: string[]): boolean { return excluded.some((pattern) => pattern.endsWith("/") ? path.split("/").includes(pattern.slice(0, -1)) : path.includes(pattern)); }

function searchSources(paths: string[], read: (path: string) => { path: string; text: string } | undefined, query: string, excluded: string[], maxFileBytes: number): SearchResult[] {
  const queryTokens = tokens(query);
  const results: SearchResult[] = [];
  for (const path of paths.filter((candidate) => languageForPath(candidate) && !isExcluded(candidate, excluded)).sort()) {
    const source = read(path);
    if (!source) continue;
    if (Buffer.byteLength(source.text, "utf8") > maxFileBytes) continue;
    const extracted = extractSource(path, source.text);
    for (const candidate of extracted.functions.filter((fn) => fn.exported)) {
      const ranked = rank(candidate, queryTokens);
      if (ranked.score <= 0) continue;
      results.push({ language: candidate.language, path: candidate.path, name: candidate.name, startLine: candidate.startLine, endLine: candidate.endLine, score: Number(ranked.score.toFixed(4)), reason: ranked.reason });
    }
  }
  return results.sort((left, right) => right.score - left.score || `${left.path}\0${left.name}\0${left.startLine}`.localeCompare(`${right.path}\0${right.name}\0${right.startLine}`)).slice(0, 20);
}

export function findHelpers(cwd: string, query: string, requestedRef = "HEAD", staged = false): FindReport {
  const diagnostics: Diagnostic[] = [];
  const report: FindReport = { schemaVersion: 1, status: "complete", ref: { requested: staged ? "INDEX" : requestedRef }, query, diagnostics, results: [] };
  try {
    assertGitRepository(cwd);
    const resolved = staged ? undefined : resolveCommit(cwd, requestedRef);
    const paths = staged ? listIndexPaths(cwd) : listSnapshotPaths(cwd, resolved!);
    const commit = resolved;
    if (commit) report.ref.commit = commit;
    const configSource = staged ? readIndexSnapshot(cwd, ".redundo.json") : readSnapshot(cwd, resolved!, ".redundo.json");
    let excluded = DEFAULT_EXCLUDED;
    let maxFileBytes = 512 * 1024;
    if (configSource) {
      try {
        const config = JSON.parse(configSource.text) as { excludedPaths?: unknown; maxFileBytes?: unknown };
        if (Array.isArray(config.excludedPaths) && config.excludedPaths.every((value) => typeof value === "string")) excluded = config.excludedPaths as string[];
        if (typeof config.maxFileBytes === "number" && config.maxFileBytes > 0 && config.maxFileBytes <= 10 * 1024 * 1024) maxFileBytes = config.maxFileBytes;
      } catch { diagnostics.push({ code: "INVALID_CONFIG", severity: "warning", path: ".redundo.json", message: "Could not parse .redundo.json; using search defaults." }); }
    }
    report.results = searchSources(paths, (path) => staged ? readIndexSnapshot(cwd, path) : readSnapshot(cwd, resolved!, path), query, excluded, maxFileBytes);
  } catch (error) {
    report.status = "incomplete";
    diagnostics.push({ code: "SEARCH_ERROR", severity: "error", message: error instanceof Error ? error.message : String(error) });
  }
  return report;
}
