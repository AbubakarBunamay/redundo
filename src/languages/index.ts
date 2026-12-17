import type { Diagnostic, FunctionCandidate, Language } from "../types";
import { extractTypeScript } from "./typescript";
import { extractTextFunctions } from "./text";
import { extractPythonFunctions } from "./python";

export interface ExtractedSource {
  functions: FunctionCandidate[];
  diagnostics: Diagnostic[];
}

export function languageForPath(path: string): Language | undefined {
  if (/\.tsx?$/.test(path) && !/\.d\.ts$/.test(path)) return "typescript";
  if (/\.jsx?$/.test(path)) return "javascript";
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
  if (!language) return { functions: [], diagnostics: [{ code: "UNSUPPORTED_FILE", severity: "info", path, message: "No Redundo language adapter is enabled for this file." }] };
  if (language === "typescript" || language === "javascript") return extractTypeScript(path, text, language);
  if (language === "python") return extractPythonFunctions(path, text);
  return extractTextFunctions(path, text, language);
}
