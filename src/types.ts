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

export type MatchKind = "exact" | "likely" | "near";

export interface Finding {
  ruleId: "duplicate-helper";
  matchKind: MatchKind;
  language: Language;
  changed: SourceReference;
  existing: SourceReference;
  /** True when this change added both functions, so neither is an established helper. */
  bothNew: boolean;
  /** What has to happen before the existing helper can be reused, when it is not public. */
  note?: string;
  evidence: {
    summary: string;
    fingerprint: string;
    signature: string;
    score?: number;
    differences?: string[];
  };
}

/** Who can call a function: everyone, its package, its file, its class, or everyone despite a private-looking name. */
export type Access = "public" | "package" | "file" | "class" | "convention";

/** The parts of a signature, kept apart so that a difference can be named. */
export interface Signature {
  /** Everything that must be equal even for a likely match, such as defaults and `async`. */
  fixed: string;
  parameters: string[];
  returns: string;
  generics: string;
  /** The class or type the body depends on, or an empty string. */
  owner: string;
  /** Where that owner is declared. Types with the same name in different places are different types. */
  ownerScope: string;
}

export interface SkippedFunction {
  name: string;
  startLine: number;
  endLine: number;
  reason: string;
}

export interface FunctionCandidate {
  name: string;
  path: string;
  startLine: number;
  endLine: number;
  start: number;
  end: number;
  exported: boolean;
  access: Access;
  /** The class or type that declares this function, if any. */
  container: string;
  /** Declared inside another function or object, so it cannot be reused where it is. */
  nested: boolean;
  language: Language;
  parameterCount: number;
  signature: string;
  shape: Signature;
  fingerprint: string;
  bodyFingerprint: string;
  normalizedBody: string;
  trivial: boolean;
}

export interface Coverage {
  /** Functions this change added or edited. */
  changedFunctions: number;
  checkedFunctions: number;
  existingHelpers: number;
  skippedFunctions: Array<{ path: string; name: string; startLine: number; reason: string }>;
  /** Changed files that were not read at all, for example because the language is not supported. */
  unreadFiles: number;
}

export interface ScanReport {
  schemaVersion: 2;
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
  coverage: Coverage;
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
}

export interface SearchResult {
  language: Language;
  path: string;
  name: string;
  startLine: number;
  endLine: number;
  score: number;
  reason: string;
  access: Access;
}

export interface FindReport {
  schemaVersion: 2;
  status: "complete" | "incomplete";
  ref: { requested: string; commit?: string };
  query: string;
  diagnostics: Diagnostic[];
  results: SearchResult[];
}
