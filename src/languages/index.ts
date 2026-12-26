import type { Diagnostic, FunctionCandidate, Language, SkippedFunction } from "../types";
import { extractTypeScript } from "./typescript";
import { extractTextFunctions } from "./text";
import { extractPythonFunctions } from "./python";

export interface ExtractedSource {
  functions: FunctionCandidate[];
  skipped: SkippedFunction[];
  diagnostics: Diagnostic[];
}

export function languageForPath(path: string): Language | undefined {
  if (/\.d\.(?:ts|mts|cts)$/.test(path)) return undefined;
  if (/\.(?:tsx?|mts|cts)$/.test(path)) return "typescript";
  if (/\.(?:jsx?|mjs|cjs)$/.test(path)) return "javascript";
  if (/\.dart$/.test(path)) return "dart";
  if (/\.php$/.test(path)) return "php";
  if (/\.(?:c|h)$/.test(path)) return "c";
  if (/\.rs$/.test(path)) return "rust";
  if (/\.go$/.test(path)) return "go";
  if (/\.pyw?$/.test(path)) return "python";
  return undefined;
}

export function extractSource(path: string, text: string): ExtractedSource {
  const language = languageForPath(path);
  if (!language) return { functions: [], skipped: [], diagnostics: [{ code: "UNSUPPORTED_FILE", severity: "info", path, message: "No Redundo language adapter is enabled for this file." }] };
  try {
    if (language === "typescript" || language === "javascript") return extractTypeScript(path, text, language);
    if (language === "python") return extractPythonFunctions(path, text);
    return extractTextFunctions(path, text, language);
  } catch {
    // Extremely deep nesting can exhaust the stack. One such file must not stop the scan.
    return { functions: [], skipped: [], diagnostics: [{ code: "PARSE_FAILED", severity: "warning", path, message: "Skipped because this file could not be parsed; it may be nested too deeply." }] };
  }
}
