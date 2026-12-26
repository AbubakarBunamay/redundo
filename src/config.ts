import { languageForPath } from "./languages";
import type { Diagnostic, ScanConfig } from "./types";

export const CONFIG_PATH = ".redundo.json";
const MAX_CONFIGURABLE_BYTES = 10 * 1024 * 1024;

export const DEFAULT_CONFIG: ScanConfig = {
  excludedPaths: ["node_modules/", "vendor/", "dist/", "build/", "coverage/", ".git/", ".generated."],
  maxFileBytes: 512 * 1024,
  includePrivateGoHelpers: false,
};

/** Reads configuration as data. Anything invalid falls back to a default and is reported. */
export function parseConfig(text: string | undefined, diagnostics: Diagnostic[]): ScanConfig {
  if (text === undefined) return DEFAULT_CONFIG;
  const warn = (message: string): void => { diagnostics.push({ code: "INVALID_CONFIG", severity: "warning", path: CONFIG_PATH, message }); };
  let parsed: unknown;
  try { parsed = JSON.parse(text); }
  catch { parsed = undefined; }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    warn(`Could not read ${CONFIG_PATH} as a JSON object; using defaults.`);
    return DEFAULT_CONFIG;
  }
  const { excludedPaths, maxFileBytes, includePrivateGoHelpers } = parsed as { excludedPaths?: unknown; maxFileBytes?: unknown; includePrivateGoHelpers?: unknown };
  const config = { ...DEFAULT_CONFIG };
  if (Array.isArray(excludedPaths) && excludedPaths.every((value) => typeof value === "string" && value.length > 0)) config.excludedPaths = excludedPaths as string[];
  else if (excludedPaths !== undefined) warn("excludedPaths must be a list of non-empty strings; using the default list.");
  if (typeof maxFileBytes === "number" && maxFileBytes > 0 && maxFileBytes <= MAX_CONFIGURABLE_BYTES) config.maxFileBytes = maxFileBytes;
  else if (maxFileBytes !== undefined) warn(`maxFileBytes must be between 1 and ${MAX_CONFIGURABLE_BYTES}; using the default limit.`);
  if (typeof includePrivateGoHelpers === "boolean") config.includePrivateGoHelpers = includePrivateGoHelpers;
  else if (includePrivateGoHelpers !== undefined) warn("includePrivateGoHelpers must be a boolean; using the default (false).");
  return config;
}

/** `name/` matches a directory at any depth, `a/b/` matches a directory path, anything else matches as text. */
export function isExcluded(path: string, excludedPaths: string[]): boolean {
  return excludedPaths.some((pattern) => pattern.endsWith("/") ? `/${path}`.includes(`/${pattern.replace(/^\.?\//, "")}`) : path.includes(pattern));
}

/** Keeps supported, non-excluded paths and reports the skipped ones as a single count. */
export function selectPaths(paths: string[], config: ScanConfig, diagnostics: Diagnostic[]): string[] {
  const supported = paths.filter((path) => languageForPath(path) !== undefined);
  const selected = supported.filter((path) => !isExcluded(path, config.excludedPaths));
  const skipped = supported.length - selected.length;
  if (skipped > 0) diagnostics.push({ code: "SKIPPED_PATH", severity: "info", message: `Skipped ${skipped} ${skipped === 1 ? "file" : "files"} matching the generated or vendored path rules.` });
  return selected.sort();
}
