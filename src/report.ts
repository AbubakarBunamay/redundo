import { compareText } from "./order";
import type { Coverage, Diagnostic, FindReport, Finding, ScanReport } from "./types";

/** Replaces control characters, so a path or name cannot forge terminal output or CI log commands. */
function printable(value: string): string { return value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "\ufffd"); }

function location(reference: { path: string; startLine: number; name: string }): string {
  return `${printable(reference.path)}:${reference.startLine}  ${printable(reference.name)}`;
}

const MAX_LISTED_SKIPS = 10;

function count(value: number, noun: string): string { return `${value} ${noun}${value === 1 ? "" : "s"}`; }

/** Says what was not compared, so an empty result is never mistaken for proof. */
function coverageLines(coverage: Coverage): string[] {
  const { skippedFunctions: skipped } = coverage;
  const lines: string[] = [];
  if (skipped.length > 0) {
    lines.push("", `Skipped ${skipped.length} of ${count(coverage.changedFunctions, "changed function")}:`);
    for (const fn of skipped.slice(0, MAX_LISTED_SKIPS)) lines.push(`  ${location(fn)}  ${fn.reason}`);
    if (skipped.length > MAX_LISTED_SKIPS) lines.push(`  and ${skipped.length - MAX_LISTED_SKIPS} more; use --format json to list them all`);
  }
  if (coverage.unreadFiles > 0) lines.push("", `Not read: ${count(coverage.unreadFiles, "changed file")}, such as unsupported, generated, excluded, or oversized files.`);
  return lines;
}

export function renderText(report: ScanReport): string {
  if (report.status !== "complete") return "Redundo could not complete the scan.";
  const { coverage, findings } = report;
  const checked = `${count(coverage.checkedFunctions, "changed function")} checked against ${count(coverage.existingHelpers, "existing helper")}`;
  if (findings.length === 0) {
    const range = `between ${report.baseline.commit?.slice(0, 12) ?? "an empty repository"} and ${report.head.commit?.slice(0, 12) ?? "the staged index"}`;
    return [coverage.checkedFunctions === 0 ? `Redundo: no functions to compare ${range}.` : `Redundo: no duplicates found in the ${checked}, ${range}.`, ...coverageLines(coverage)].join("\n");
  }
  const lines = [`Redundo: ${count(findings.length, "possible reuse suggestion")} (${checked})`];
  for (const finding of findings) {
    lines.push("");
    lines.push(location(finding.changed));
    lines.push(`  ${finding.bothNew ? "Same code, both new in this change" : finding.matchKind === "likely" ? "Likely reuse" : "Possible reuse"}: ${location(finding.existing)}`);
    if (finding.matchKind === "likely") for (const difference of finding.evidence.differences ?? []) lines.push(`  Difference: ${printable(difference)}`);
    if (finding.note) lines.push(`  Note: ${finding.note}`);
    lines.push(`  Evidence: ${finding.evidence.summary}`);
    if (finding.matchKind === "near" && finding.evidence.score !== undefined) lines.push(`  Similarity signal: ${finding.evidence.score.toFixed(2)} (opt-in, not equivalence)`);
  }
  return [...lines, ...coverageLines(coverage)].join("\n");
}

export function renderFindText(report: FindReport): string {
  if (report.status !== "complete") return "Redundo could not complete the search.";
  if (report.results.length === 0) return `Redundo: no helpers matched "${report.query}".`;
  const lines = [`Redundo: ${report.results.length} helper result${report.results.length === 1 ? "" : "s"} for "${report.query}"`];
  for (const result of report.results) lines.push(`\n${location(result)} [${result.language}${result.access === "public" ? "" : ", private"}]\n  Match: ${(result.score * 100).toFixed(0)}% — ${result.reason}`);
  return lines.join("\n");
}

export function renderFindJson(report: FindReport): string { return `${JSON.stringify(report, null, 2)}\n`; }

export function renderJson(report: ScanReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

export function diagnosticLines(diagnostics: Diagnostic[]): string {
  return diagnostics.map((diagnostic) => `redundo ${diagnostic.severity}: ${printable(diagnostic.message)}${diagnostic.path ? ` (${printable(diagnostic.path)})` : ""}`).join("\n");
}

export function sortFindings(findings: Finding[]): Finding[] {
  return findings.sort((left, right) => compareText(left.changed.path, right.changed.path)
    || left.changed.startLine - right.changed.startLine
    || compareText(left.changed.name, right.changed.name)
    || compareText(left.existing.path, right.existing.path));
}
