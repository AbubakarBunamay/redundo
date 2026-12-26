import type { Diagnostic, FunctionCandidate } from "../types";
import { bracketPairs, fingerprintOf, isTrivialBody, joinTokens, lex, lineCounter, maskSource, renameParameters, splitParameters, tokensWithin, type Token } from "./lexer";

/** Marks literal starts for indentation, without exposing their contents to structural parsing. */
function bodyLayout(masked: string, tokens: Token[]): { text: string; literalContinuations: Set<number> } {
  const characters = masked.split("");
  const literalContinuations = new Set<number>();
  for (const token of tokens) {
    if (token.kind !== "string") continue;
    characters[token.start] = "x";
    for (let offset = token.text.indexOf("\n"); offset !== -1; offset = token.text.indexOf("\n", offset + 1)) {
      if (token.start + offset + 1 < token.end) literalContinuations.add(token.start + offset + 1);
    }
  }
  return { text: characters.join(""), literalContinuations };
}

/** Finds a suite's exclusive boundary, not the last non-blank character of the masked text. */
function bodyEnd(layout: ReturnType<typeof bodyLayout>, bodyStart: number, inline: boolean): number {
  const { text, literalContinuations } = layout;
  let cursor = bodyStart;
  let depth = 0;
  let continued = false;
  while (cursor < text.length) {
    const lineEnd = text.indexOf("\n", cursor);
    const end = lineEnd === -1 ? text.length : lineEnd;
    const line = text.slice(cursor, end);
    if (line.trim()) {
      if (!(inline && cursor === bodyStart) && depth === 0 && !continued && !literalContinuations.has(cursor) && !/^[ \t]/.test(line)) return cursor;
      for (const character of line) {
        if ("([{".includes(character)) depth += 1;
        if (")]}".includes(character)) depth = Math.max(0, depth - 1);
      }
      continued = line.trimEnd().endsWith("\\");
    }
    if (inline && depth === 0 && !continued && !literalContinuations.has(end + 1)) return end;
    cursor = end + 1;
  }
  return text.length;
}

/** Adds tokens for line breaks and block depth, because both carry meaning in Python. */
function withLayout(text: string, tokens: Token[]): Token[] {
  const result: Token[] = [];
  const indents: number[] = [];
  let depth = 0;
  let previousEnd: number | undefined;
  for (const token of tokens) {
    const gap = previousEnd === undefined ? "" : text.slice(previousEnd, token.start);
    const continued = /\\\r?\n/.test(gap);
    if (depth === 0 && !continued && (previousEnd === undefined || gap.includes("\n"))) {
      const lineStart = text.lastIndexOf("\n", token.start - 1) + 1;
      const width = token.start - lineStart;
      while (indents.length > 0 && indents[indents.length - 1] > width) indents.pop();
      if (indents.length === 0 || indents[indents.length - 1] < width) indents.push(width);
      result.push({ kind: "layout", text: `\n${indents.length}`, start: token.start, end: token.start });
    }
    if (["(", "[", "{"].includes(token.text)) depth += 1;
    if ([")", "]", "}"].includes(token.text)) depth -= 1;
    result.push(token);
    previousEnd = token.end;
  }
  return result;
}

function withoutDocstring(tokens: Token[]): Token[] {
  const documented = tokens[0]?.kind === "layout" && tokens[1]?.kind === "string" && !/^[bBfF]/.test(tokens[1].text) && tokens[2]?.kind === "layout";
  return documented ? tokens.slice(2) : tokens;
}

function decoratorsBefore(text: string, start: number): string {
  const decorators: string[] = [];
  let lineStart = start;
  while (lineStart > 0) {
    const previous = text.lastIndexOf("\n", lineStart - 2) + 1;
    if (text[previous] !== "@") break;
    decorators.unshift(text.slice(previous, lineStart).trim());
    lineStart = previous;
  }
  return decorators.join(" ");
}

export function extractPythonFunctions(path: string, text: string): { functions: FunctionCandidate[]; diagnostics: Diagnostic[] } {
  const functions: FunctionCandidate[] = [];
  const diagnostics: Diagnostic[] = [];
  const tokens = lex(text, "python");
  const masked = maskSource(text, tokens);
  const layout = bodyLayout(masked, tokens);
  const lineOf = lineCounter(text);
  const pairs = bracketPairs(masked);
  for (const match of masked.matchAll(/^(async[ \t]+)?def[ \t]+([\p{L}_][\p{L}\p{N}_]*)[ \t]*(\[[^\]]*\])?[ \t]*\(/gmu)) {
    const name = match[2];
    if (name.startsWith("_")) continue;
    const start = match.index;
    const open = start + match[0].length - 1;
    const close = pairs.get(open);
    const tail = close === undefined ? undefined : /^\s*(->[^\n]*?)?\s*:(?=[ \t]*(?:\r?\n|\S|$))/.exec(masked.slice(close + 1, close + 2000));
    if (close === undefined || !tail) {
      diagnostics.push({ code: "UNSUPPORTED_SIGNATURE", severity: "info", path, message: `Skipped ${name}; its signature is outside the supported Python subset.` });
      continue;
    }
    const headerEnd = close + 1 + tail[0].length;
    const lineEnd = masked.indexOf("\n", headerEnd);
    const sameLine = layout.text.slice(headerEnd, lineEnd === -1 ? undefined : lineEnd);
    const inline = Boolean(sameLine.trim());
    const bodyStart = inline ? headerEnd : lineEnd === -1 ? masked.length : lineEnd + 1;
    const boundary = bodyEnd(layout, bodyStart, inline);
    const body = tokensWithin(tokens, headerEnd, boundary);
    const end = body.at(-1)?.end;
    if (end === undefined) {
      diagnostics.push({ code: "UNBALANCED_FUNCTION", severity: "warning", path, message: `Skipped ${name}; could not find an indented function body.` });
      continue;
    }
    const parameterNames: string[] = [];
    const shapes = splitParameters(tokensWithin(tokens, open + 1, close)).map((parameter) => {
      const nameIndex = parameter[0]?.text === "*" || parameter[0]?.text === "**" ? 1 : 0;
      if (parameter[nameIndex]?.kind !== "identifier") return joinTokens(parameter);
      parameterNames.push(parameter[nameIndex].text);
      return joinTokens(parameter.map((token, index) => index === nameIndex ? { ...token, text: "_" } : token));
    });
    const laidOut = withoutDocstring(renameParameters(withLayout(text, body), parameterNames, "python"));
    const returnType = joinTokens(lex(tail[1] ? text.slice(close + 1, headerEnd - 1) : "", "python"));
    const signature = [parameterNames.length, shapes.join(","), returnType, match[1] ? "async" : "sync", decoratorsBefore(text, start), "python"].join(":");
    functions.push({
      name,
      path,
      startLine: lineOf(start),
      endLine: lineOf(end - 1),
      start,
      end,
      exported: true,
      language: "python",
      parameterCount: parameterNames.length,
      signature,
      fingerprint: fingerprintOf(signature, joinTokens(laidOut)),
      normalizedBody: joinTokens(laidOut.filter((token) => token.kind !== "layout")),
      trivial: isTrivialBody(laidOut) || laidOut.filter((token) => token.kind !== "layout").every((token) => token.text === "pass"),
    });
  }
  return { functions, diagnostics };
}
