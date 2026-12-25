import { compareText } from "./order";
import type { Diagnostic, FindReport, Finding, ScanReport } from "./types";

/** Replaces control characters, so a path or name cannot forge terminal output or CI log commands. */
function printable(value: string): string { return value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "\ufffd"); }

function location(reference: { path: string; startLine: number; name: string }): string {
  return `${printable(reference.path)}:${reference.startLine}  ${printable(reference.name)}`;
}

export function renderText(report: ScanReport): string {
  if (report.status !== "complete") return "Redundo could not complete the scan.";
  if (report.findings.length === 0) {
    return `Redundo: no duplicate helpers found between ${report.baseline.commit?.slice(0, 12) ?? "an empty repository"} and ${report.head.commit?.slice(0, 12) ?? "the staged index"}.`;
  }
  const lines = [`Redundo: ${report.findings.length} possible reuse ${report.findings.length === 1 ? "suggestion" : "suggestions"}`];
  for (const finding of report.findings) {
    lines.push("");
    lines.push(location(finding.changed));
    lines.push(`  Possible reuse: ${location(finding.existing)}`);
    lines.push(`  Evidence: ${finding.evidence.summary}`);
    if (finding.matchKind === "near" && finding.evidence.score !== undefined) lines.push(`  Similarity signal: ${finding.evidence.score.toFixed(2)} (opt-in, not equivalence)`);
  }
  return lines.join("\n");
}

export function renderFindText(report: FindReport): string {
  if (report.status !== "complete") return "Redundo could not complete the search.";
  if (report.results.length === 0) return `Redundo: no helpers matched "${report.query}".`;
  const lines = [`Redundo: ${report.results.length} helper result${report.results.length === 1 ? "" : "s"} for "${report.query}"`];
  for (const result of report.results) lines.push(`\n${location(result)} [${result.language}]\n  Match: ${(result.score * 100).toFixed(0)}% — ${result.reason}`);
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
