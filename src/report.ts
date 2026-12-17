import type { Diagnostic, FindReport, Finding, ScanReport } from "./types";

export function renderText(report: ScanReport): string {
  if (report.status !== "complete") return "Redundo could not complete the scan.";
  if (report.findings.length === 0) {
    return `Redundo: no duplicate helpers found between ${report.baseline.commit?.slice(0, 12) ?? "unknown"} and ${report.head.commit?.slice(0, 12) ?? "unknown"}.`;
  }
  const lines = [`Redundo: ${report.findings.length} possible reuse ${report.findings.length === 1 ? "suggestion" : "suggestions"}`];
  for (const finding of report.findings) {
    lines.push("");
    lines.push(`${finding.changed.path}:${finding.changed.startLine}  ${finding.changed.name}`);
    lines.push(`  Possible reuse: ${finding.existing.path}:${finding.existing.startLine}  ${finding.existing.name}`);
    lines.push(`  Evidence: ${finding.evidence.summary}`);
    if (finding.matchKind === "near" && finding.evidence.score !== undefined) lines.push(`  Similarity signal: ${finding.evidence.score.toFixed(2)} (opt-in, not equivalence)`);
  }
  return `${lines.join("\n")}\n`;
}

export function renderFindText(report: FindReport): string {
  if (report.status !== "complete") return "Redundo could not complete the search.";
  if (report.results.length === 0) return `Redundo: no helpers matched "${report.query}".`;
  const lines = [`Redundo: ${report.results.length} helper result${report.results.length === 1 ? "" : "s"} for "${report.query}"`];
  for (const result of report.results) lines.push(`\n${result.path}:${result.startLine}  ${result.name} [${result.language}]\n  Match: ${(result.score * 100).toFixed(0)}% — ${result.reason}`);
  return `${lines.join("\n")}\n`;
}

export function renderFindJson(report: FindReport): string { return `${JSON.stringify(report, null, 2)}\n`; }

export function renderJson(report: ScanReport): string {
  return `${JSON.stringify(report, null, 2)}\n`;
}

export function diagnosticLines(diagnostics: Diagnostic[]): string {
  return diagnostics.map((diagnostic) => `redundo ${diagnostic.severity}: ${diagnostic.message}${diagnostic.path ? ` (${diagnostic.path})` : ""}`).join("\n");
}

export function sortFindings(findings: Finding[]): Finding[] {
  return findings.sort((left, right) => `${left.changed.path}\0${left.changed.startLine}\0${left.changed.name}\0${left.existing.path}`.localeCompare(`${right.changed.path}\0${right.changed.startLine}\0${right.changed.name}\0${right.existing.path}`));
}
