import { selectPaths } from "./config";
import { isPrivateGoHelper } from "./languages/go";
import { assertGitRepository, commitSnapshot, indexSnapshot, resolveCommit } from "./git";
import { compareText } from "./order";
import { errorDiagnostic, loadConfig } from "./scanner";
import { extractSnapshot } from "./source";
import type { FindReport, FunctionCandidate, SearchResult } from "./types";

const MAX_RESULTS = 20;

/** Splits text into lowercase words, including the words inside camelCase and snake_case names. */
export function words(value: string): string[] {
  return value
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** Treats short inflections as the same word, such as "format" and "formatted", but not "a" and "cat". */
function isVariant(left: string, right: string): boolean {
  const [short, long] = left.length <= right.length ? [left, right] : [right, left];
  return short.length >= 3 && long.includes(short);
}

function rank(candidate: FunctionCandidate, query: string[]): { score: number; reason: string } {
  const name = words(candidate.name);
  const path = words(candidate.path);
  const body = new Set(words(`${candidate.normalizedBody} ${candidate.signature}`));
  let score = 0;
  const reasons = new Set<string>();
  for (const word of query) {
    if (name.includes(word)) { score += 0.6; reasons.add("name"); }
    else if (name.some((part) => isVariant(part, word))) { score += 0.4; reasons.add("name variant"); }
    else if (path.includes(word)) { score += 0.3; reasons.add("path"); }
    else if (body.has(word)) { score += 0.1; reasons.add("implementation"); }
  }
  return { score: Number((score / (query.length * 0.6)).toFixed(4)), reason: [...reasons].join(", ") };
}

export function findHelpers(cwd: string, query: string, requestedRef = "HEAD", staged = false): FindReport {
  const report: FindReport = { schemaVersion: 1, status: "complete", ref: { requested: staged ? "INDEX" : requestedRef }, query, diagnostics: [], results: [] };
  try {
    assertGitRepository(cwd);
    const queryWords = [...new Set(words(query))];
    if (!staged) report.ref.commit = resolveCommit(cwd, requestedRef);
    const snapshot = report.ref.commit ? commitSnapshot(cwd, report.ref.commit) : indexSnapshot(cwd);
    const config = loadConfig(cwd, snapshot, report.diagnostics);
    const paths = selectPaths([...snapshot.keys()], config, report.diagnostics);
    const functions = extractSnapshot(cwd, snapshot, paths, config.maxFileBytes, report.diagnostics);
    if (report.diagnostics.some((diagnostic) => diagnostic.code === "SNAPSHOT_READ_ERROR")) report.status = "incomplete";
    const results: SearchResult[] = [];
    for (const candidate of [...functions.values()].flat()) {
      const privateGo = config.includePrivateGoHelpers && isPrivateGoHelper(candidate);
      if ((!candidate.exported && !privateGo) || queryWords.length === 0) continue;
      const { score, reason } = rank(candidate, queryWords);
      if (score > 0) results.push({ language: candidate.language, path: candidate.path, name: candidate.name, startLine: candidate.startLine, endLine: candidate.endLine, score, reason: privateGo ? reason + (candidate.path.endsWith("_test.go") ? "; package-local, test-only" : "; package-local") : reason });
    }
    report.results = results
      .sort((left, right) => right.score - left.score || compareText(left.path, right.path) || left.startLine - right.startLine || compareText(left.name, right.name))
      .slice(0, MAX_RESULTS);
  } catch (error) {
    report.status = "incomplete";
    report.diagnostics.push(errorDiagnostic(error, "SEARCH_ERROR"));
  }
  return report;
}
