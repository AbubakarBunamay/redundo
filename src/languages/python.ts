import { createHash } from "node:crypto";
import type { Diagnostic, FunctionCandidate } from "../types";

function lineOf(text: string, position: number): number {
  return text.slice(0, position).split("\n").length;
}

function splitParameters(value: string): string[] {
  const result: string[] = [];
  let start = 0;
  let depth = 0;
  for (let index = 0; index < value.length; index += 1) {
    if ("([{<".includes(value[index])) depth += 1;
    if (")]}>".includes(value[index])) depth -= 1;
    if (value[index] === "," && depth === 0) { result.push(value.slice(start, index).trim()); start = index + 1; }
  }
  if (value.slice(start).trim()) result.push(value.slice(start).trim());
  return result;
}

function parameterName(parameter: string): string | undefined {
  return /^(?:\*{0,2})([A-Za-z_]\w*)/.exec(parameter.trim())?.[1];
}

function stripCommentsAndNormalize(value: string): string {
  return value.replace(/#[^\n]*/g, " ").replace(/\s+/g, " ").trim();
}

function canonicalBody(body: string, parameters: string[]): string {
  const names = new Map(parameters.map((name, index) => [name, `__param_${index}`]));
  const tokenized = body.replace(/("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|([A-Za-z_]\w*)/g, (whole, literal: string | undefined, identifier: string | undefined, offset: number, full: string) => {
    if (literal || !identifier || !names.has(identifier)) return whole;
    const before = full.slice(0, offset).trimEnd();
    if (before.endsWith(".")) return identifier;
    return names.get(identifier)!;
  });
  return stripCommentsAndNormalize(tokenized);
}

function bodyEnd(text: string, bodyStart: number, definitionIndent: number): number | undefined {
  let cursor = bodyStart;
  let lastBodyEnd: number | undefined;
  while (cursor < text.length) {
    const lineEnd = text.indexOf("\n", cursor);
    const end = lineEnd === -1 ? text.length : lineEnd;
    const line = text.slice(cursor, end);
    const indentation = line.match(/^[ \t]*/)?.[0].length ?? 0;
    if (line.trim() && indentation <= definitionIndent) break;
    if (line.trim()) lastBodyEnd = end;
    cursor = lineEnd === -1 ? text.length : lineEnd + 1;
  }
  return lastBodyEnd;
}

export function extractPythonFunctions(path: string, text: string): { functions: FunctionCandidate[]; diagnostics: Diagnostic[] } {
  const functions: FunctionCandidate[] = [];
  const diagnostics: Diagnostic[] = [];
  const pattern = /^(\s*)(?:(?:async)\s+)?def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*(?:->\s*[^:]+)?\s*:\s*(?:#.*)?$/gm;
  for (const match of text.matchAll(pattern)) {
    const indent = match[1]?.length ?? 0;
    const name = match[2];
    const parameterText = match[3] ?? "";
    if (!name || indent !== 0 || name.startsWith("_")) continue;
    const start = match.index ?? 0;
    const headerEnd = start + match[0].length;
    const bodyStart = text[headerEnd] === "\n" ? headerEnd + 1 : headerEnd;
    const end = bodyEnd(text, bodyStart, indent);
    if (end === undefined) {
      diagnostics.push({ code: "UNBALANCED_FUNCTION", severity: "warning", path, message: `Skipped ${name}; could not find an indented function body.` });
      continue;
    }
    const parameters = splitParameters(parameterText);
    const names = parameters.length === 0 ? [] : parameters.map(parameterName);
    if (names.some((value) => !value)) {
      diagnostics.push({ code: "UNSUPPORTED_PARAMETERS", severity: "info", path, message: `Skipped ${name}; only simple Python parameters are supported by the python adapter.` });
      continue;
    }
    const parameterNames = names as string[];
    const body = text.slice(bodyStart, end);
    const normalizedBody = canonicalBody(body, parameterNames);
    const parameterShapes = parameters.map((parameter) => parameter.replace(/^(\*{0,2})[A-Za-z_]\w*\s*(?::\s*)?/, "$1").replace(/\s+/g, " ").trim());
    const signature = `${parameterNames.length}:${parameterShapes.join(",")}:python`;
    functions.push({
      name,
      path,
      startLine: lineOf(text, start),
      endLine: lineOf(text, end),
      start,
      end,
      exported: true,
      language: "python",
      parameterCount: parameterNames.length,
      signature,
      fingerprint: createHash("sha256").update(`${signature}\n${normalizedBody}`).digest("hex"),
      normalizedBody,
      trivial: parameterNames.length === 0 && normalizedBody.length < 20 || /^return\s+[A-Za-z_]\w*\s*$/.test(normalizedBody),
    });
  }
  return { functions, diagnostics };
}
