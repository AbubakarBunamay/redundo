import { createHash } from "node:crypto";
import type { Diagnostic, FunctionCandidate, Language } from "../types";

interface Match { name: string; parameters: string; start: number; bodyStart: number; exported: boolean; prefix: string; }

function lineOf(text: string, position: number): number {
  return text.slice(0, position).split("\n").length;
}

function findBraceEnd(text: string, open: number): number | undefined {
  let depth = 0;
  let quote: string | undefined;
  let lineComment = false;
  let blockComment = false;
  for (let index = open; index < text.length; index += 1) {
    const current = text[index];
    const next = text[index + 1];
    if (lineComment) { if (current === "\n") lineComment = false; continue; }
    if (blockComment) { if (current === "*" && next === "/") { blockComment = false; index += 1; } continue; }
    if (quote) { if (current === "\\") { index += 1; continue; } if (current === quote) quote = undefined; continue; }
    if (current === "/" && next === "/") { lineComment = true; index += 1; continue; }
    if (current === "/" && next === "*") { blockComment = true; index += 1; continue; }
    if (current === "\"" || current === "'" || current === "`") { quote = current; continue; }
    if (current === "{") depth += 1;
    if (current === "}" && --depth === 0) return index;
  }
  return undefined;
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

function parameterName(parameter: string, language: "dart" | "php" | "c" | "rust" | "go"): string | undefined {
  const value = parameter.replace(/^\.\.\./, "").trim();
  if (language === "go") return /^([A-Za-z_]\w*)\b/.exec(value)?.[1];
  if (language === "rust") {
    if (/^(?:&\s*(?:'?[A-Za-z_]\w*)?\s*(?:mut\s+)?|mut\s+)?self\b/.test(value)) return "self";
    return /^(?:mut\s+)?([A-Za-z_]\w*)\s*:/.exec(value)?.[1];
  }
  const match = /([A-Za-z_$][\w$]*)\s*(?:=[\s\S]*)?$/.exec(value);
  return match?.[1];
}

function stripCommentsAndNormalize(value: string): string {
  return value.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ").replace(/#[^\n]*/g, " ").replace(/\s+/g, " ").trim();
}

function canonicalBody(body: string, parameters: string[]): string {
  const names = new Map(parameters.map((name, index) => [name, `__param_${index}`]));
  const tokenized = body.replace(/("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|([A-Za-z_$][\w$]*)/g, (whole, literal: string | undefined, identifier: string | undefined, offset: number, full: string) => {
    if (literal || !identifier || !names.has(identifier)) return whole;
    const before = full.slice(0, offset).trimEnd();
    if (before.endsWith(".")) return identifier;
    return names.get(identifier)!;
  });
  return stripCommentsAndNormalize(tokenized);
}

function matchesFor(language: Language, text: string): Match[] {
  const patterns: RegExp[] = language === "php"
    ? [/function\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*(?::\s*[^\{]+)?\s*\{/g]
    : language === "c"
      ? [/(?:^|[;}]|\n)\s*((?:(?:static|inline|extern|const|unsigned|signed|long|short)\s+)*[A-Za-z_]\w*[\s*]+)([A-Za-z_]\w*)\s*\(([^)]*)\)\s*\{/gm]
      : language === "go"
        ? [/\bfunc\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)\s*\(([^)]*)\)\s*(?:\([^)]*\)|[^\{\n]*)?\s*\{/g]
        : language === "rust"
          ? [/(?:^|\n)\s*((?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn)\s+([A-Za-z_]\w*)\s*(?:<[^>{}]*>)?\s*\(([^)]*)\)\s*(?:->\s*[^\{]+)?\s*\{/gm]
          : [/(?:^|[;}]|\n)\s*(?:(?:async)\s+)?(?:[A-Za-z_<>{}\[\]?]+\s+)?([A-Za-z_]\w*)\s*\(([^)]*)\)\s*\{/gm];
  const matches: Match[] = [];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const name = language === "c" ? match[2] : language === "rust" ? match[2] : match[1];
      const parameters = language === "c" ? match[3] : language === "rust" ? match[3] : match[2];
      if (!name || parameters === undefined || ["if", "for", "while", "switch", "catch"].includes(name)) continue;
      const start = match.index ?? 0;
      const bodyStart = start + match[0].lastIndexOf("{");
      const exported = language === "c"
        ? !/\bstatic\b/.test(match[0])
        : language === "go"
          ? /^[A-Z]/.test(name)
          : language === "rust"
            ? /\bpub(?:\s*\(|\s)/.test(match[1])
            : true;
      matches.push({ name, parameters, start, bodyStart, exported, prefix: match[0] });
    }
  }
  return matches.sort((left, right) => left.start - right.start);
}

export function extractTextFunctions(path: string, text: string, language: "dart" | "php" | "c" | "rust" | "go"): { functions: FunctionCandidate[]; diagnostics: Diagnostic[] } {
  const functions: FunctionCandidate[] = [];
  const diagnostics: Diagnostic[] = [];
  for (const match of matchesFor(language, text)) {
    const end = findBraceEnd(text, match.bodyStart);
    if (end === undefined) {
      diagnostics.push({ code: "UNBALANCED_FUNCTION", severity: "warning", path, message: `Skipped ${match.name}; could not find its closing brace.` });
      continue;
    }
    const parameters = splitParameters(match.parameters);
    const names = parameters.length === 0 ? [] : parameters.map((parameter) => parameterName(parameter, language));
    if (names.some((name) => !name)) {
      diagnostics.push({ code: "UNSUPPORTED_PARAMETERS", severity: "info", path, message: `Skipped ${match.name}; only simple named parameters are supported by the ${language} adapter.` });
      continue;
    }
    const parameterNames = names as string[];
    const body = text.slice(match.bodyStart + 1, end);
    const normalizedBody = canonicalBody(body, parameterNames);
    const parameterShapes = parameters.map((parameter) => {
      const withoutName = language === "go"
        ? parameter.replace(/^[A-Za-z_]\w*\s+/, "")
        : language === "rust"
          ? parameter.replace(/^(?:&\s*(?:'?[A-Za-z_]\w*)?\s*(?:mut\s+)?|mut\s+)?([A-Za-z_]\w*)\s*:\s*/, "")
          : parameter.replace(/([A-Za-z_$][\w$]*)\s*(?:=[\s\S]*)?$/, "").replace(/^\.\.\./, "rest");
      return stripCommentsAndNormalize(withoutName);
    });
    const signature = `${parameterNames.length}:${parameterShapes.join(",")}:${language}`;
    functions.push({
      name: match.name,
      path,
      startLine: lineOf(text, match.start),
      endLine: lineOf(text, end),
      start: match.start,
      end,
      exported: match.exported && !match.name.startsWith("_"),
      language,
      parameterCount: parameterNames.length,
      signature,
      fingerprint: createHash("sha256").update(`${signature}\n${normalizedBody}`).digest("hex"),
      normalizedBody,
      trivial: parameterNames.length === 0 && normalizedBody.length < 20 || /^return\s+[A-Za-z_$][\w$]*\s*;?$/.test(normalizedBody),
    });
  }
  return { functions, diagnostics };
}
