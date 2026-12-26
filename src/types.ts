export type DiagnosticSeverity = "info" | "warning" | "error";
export type Language = "typescript" | "javascript" | "dart" | "php" | "c" | "rust" | "go" | "python";

export interface Diagnostic {
  code: string;
  severity: DiagnosticSeverity;
  message: string;
  path?: string;
}

export interface SourceReference {
  path: string;
  name: string;
  startLine: number;
  endLine: number;
}

export interface Finding {
  ruleId: "duplicate-helper";
  matchKind: "exact" | "near";
  language: Language;
  changed: SourceReference;
  existing: SourceReference;
  evidence: {
    summary: string;
    fingerprint: string;
    signature: string;
    score?: number;
    differences?: string[];
  };
}

export interface FunctionCandidate {
  name: string;
  path: string;
  startLine: number;
  endLine: number;
  start: number;
  end: number;
  exported: boolean;
  /** Declared package for Go candidates; absent when it cannot be identified. */
  goPackage?: string;
  language: Language;
  parameterCount: number;
  signature: string;
  fingerprint: string;
  normalizedBody: string;
  trivial: boolean;
}

export interface ScanReport {
  schemaVersion: 1;
  status: "complete" | "incomplete" | "invalid";
  baseline: {
    requested: string;
    commit?: string;
  };
  head: {
    requested: string;
    commit?: string;
  };
  diagnostics: Diagnostic[];
  findings: Finding[];
}

export interface ChangedRange {
  startLine: number;
  endLine: number;
}

export interface ChangedFile {
  path: string;
  oldPath?: string;
  status: string;
  ranges: ChangedRange[];
}

export interface ScanConfig {
  excludedPaths: string[];
  maxFileBytes: number;
  includePrivateGoHelpers: boolean;
}

export interface SearchResult {
  language: Language;
  path: string;
  name: string;
  startLine: number;
  endLine: number;
  score: number;
  reason: string;
}

export interface FindReport {
  schemaVersion: 1;
  status: "complete" | "incomplete";
  ref: { requested: string; commit?: string };
  query: string;
  diagnostics: Diagnostic[];
  results: SearchResult[];
}
