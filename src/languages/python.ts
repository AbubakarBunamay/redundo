import type { Diagnostic, FunctionCandidate, Signature, SkippedFunction } from "../types";
import { bracketPairs, fingerprintOf, isTrivialBody, joinTokens, lex, lineCounter, maskSource, renameParameters, signatureText, splitParameters, tokensWithin, type Token } from "./lexer";

const KEYWORDS = new Set(("False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal "
  + "not or pass raise return try while with yield").split(" "));
// Nested scopes, or code that looks names up as text, make renaming unsafe.
const RENAMING_HAZARDS = new Set(["def", "class", "lambda", "locals", "vars", "eval", "exec", "dir"]);

interface Line { start: number; indent: number; }

/** Lists the lines that start a statement. Continuations inside brackets or after a backslash are left out. */
function statementLines(text: string, tokens: Token[], pairs: Map<number, number>): Line[] {
  const lines: Line[] = [];
  let coveredTo = -1;
  tokens.forEach((token, index) => {
    const previous = tokens[index - 1];
    if (!previous || text.slice(previous.end, token.start).includes("\n")) {
      const lineStart = token.start === 0 ? 0 : text.lastIndexOf("\n", token.start - 1) + 1;
      if (coveredTo < token.start && previous?.text !== "\\") lines.push({ start: lineStart, indent: token.start - lineStart });
    }
    if (token.kind === "operator") coveredTo = Math.max(coveredTo, pairs.get(token.start) ?? -1);
  });
  return lines;
}

/** Maps the start of each statement line to the end of the block it opens. */
function blockEnds(lines: Line[], length: number): Map<number, number> {
  const ends = new Map<number, number>();
  const following: Line[] = [];
  for (const line of [...lines].reverse()) {
    while (following.length > 0 && following[following.length - 1].indent > line.indent) following.pop();
    ends.set(line.start, following[following.length - 1]?.start ?? length);
    following.push(line);
  }
  return ends;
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

/** Returns the names in an assignment target such as `a, (b, *c)`, or nothing when it is anything else. */
function targetNames(tokens: Token[]): string[] {
  const simple = tokens.every((token) => token.kind === "identifier" ? !KEYWORDS.has(token.text) : [",", "*", "(", ")", "[", "]"].includes(token.text));
  // `a[b] = 1` changes an item and binds no name.
  const subscript = tokens.some((token, index) => ["(", "["].includes(token.text) && tokens[index - 1]?.kind === "identifier");
  return simple && !subscript ? tokens.filter((token) => token.kind === "identifier").map((token) => token.text) : [];
}

function statementsOf(tokens: Token[]): Token[][] {
  const statements: Token[][] = [[]];
  let depth = 0;
  for (const token of tokens) {
    if (["(", "[", "{"].includes(token.text)) depth += 1;
    if ([")", "]", "}"].includes(token.text)) depth -= 1;
    if (token.kind === "layout" || (token.text === ";" && depth === 0)) statements.push([]);
    else statements[statements.length - 1].push(token);
  }
  return statements;
}

/** Collects names bound by statements in the function. Python makes every one of them local to the whole function. */
function statementLocals(tokens: Token[]): { bound: Set<string>; blocked: Set<string> } {
  const bound = new Set<string>();
  const blocked = new Set<string>();
  const add = (names: string[]): void => { for (const name of names) bound.add(name); };
  for (const statement of statementsOf(tokens)) {
    const parts = statement[0]?.text === "async" ? statement.slice(1) : statement;
    const head = parts[0]?.text;
    if (["import", "from", "global", "nonlocal"].includes(head)) {
      for (const token of parts) if (token.kind === "identifier") blocked.add(token.text);
      continue;
    }
    parts.forEach((token, index) => { if (token.kind === "identifier" && parts[index + 1]?.text === ":=") bound.add(token.text); });
    if (head === "for") { add(targetNames(parts.slice(1, parts.findIndex((token) => token.text === "in")))); continue; }
    if (head === "with" || head === "except") {
      parts.forEach((token, index) => { if (token.text === "as" && parts[index + 1]?.kind === "identifier") bound.add(parts[index + 1].text); });
      continue;
    }
    let depth = 0;
    let from = 0;
    parts.forEach((token, index) => {
      if (["(", "[", "{"].includes(token.text)) depth += 1;
      if ([")", "]", "}"].includes(token.text)) depth -= 1;
      if (depth !== 0 || token.text !== "=") return;
      const target = parts.slice(from, index);
      add(targetNames(target[1]?.text === ":" ? target.slice(0, 1) : target));
      from = index + 1;
    });
  }
  return { bound, blocked };
}

/** Collects comprehension variables that are used nowhere outside the comprehension that binds them. */
function comprehensionLocals(tokens: Token[]): string[] {
  const spans = new Map<string, Array<[number, number]>>();
  const rejected = new Set<string>();
  const opens: number[] = [];
  const closes = new Map<number, number>();
  tokens.forEach((token, index) => {
    if (["(", "[", "{"].includes(token.text)) opens.push(index);
    if ([")", "]", "}"].includes(token.text)) closes.set(opens.pop() ?? -1, index);
  });
  const enclosing: number[] = [];
  tokens.forEach((token, index) => {
    if (["(", "[", "{"].includes(token.text)) enclosing.push(index);
    if ([")", "]", "}"].includes(token.text)) enclosing.pop();
    const open = enclosing[enclosing.length - 1];
    if (token.text !== "for" || open === undefined) return;
    const close = closes.get(open) ?? tokens.length;
    let inside = index;
    while (inside < close && tokens[inside].text !== "in") inside += 1;
    // The iterable is read before the variable exists, so the same name there means something else.
    let end = inside + 1;
    for (let depth = 0; end < close; end += 1) {
      if (["(", "[", "{"].includes(tokens[end].text)) depth += 1;
      if ([")", "]", "}"].includes(tokens[end].text)) depth -= 1;
      if (depth === 0 && ["for", "if", "async"].includes(tokens[end].text)) break;
    }
    for (const name of targetNames(tokens.slice(index + 1, inside))) {
      spans.set(name, [...(spans.get(name) ?? []), [open, close]]);
      if (tokens.slice(inside + 1, end).some((item) => mentions(item, name))) rejected.add(name);
    }
  });
  return [...spans].filter(([name, ranges]) => !rejected.has(name)
    && tokens.every((token, index) => !mentions(token, name) || ranges.some(([from, to]) => from < index && index < to))).map(([name]) => name);
}

function mentions(token: Token, name: string): boolean {
  return token.kind === "string" ? /^[rRbB]?[fF]/.test(token.text) && token.text.includes(name) : token.text === name;
}

function localNames(tokens: Token[], parameters: string[]): string[] {
  if (tokens.some((token) => token.kind === "identifier" && RENAMING_HAZARDS.has(token.text))) return [];
  const { bound, blocked } = statementLocals(tokens);
  for (const name of comprehensionLocals(tokens)) bound.add(name);
  const names = new Set<string>();
  for (const token of tokens) if (token.kind === "identifier" && bound.has(token.text) && !blocked.has(token.text) && !parameters.includes(token.text)) names.add(token.text);
  return [...names];
}

/** Reads the decorators above a function, including ones that span several lines. */
function decoratorsBefore(masked: string, tokens: Token[], lines: Line[], start: number): string {
  let first = lines.findIndex((line) => line.start === start);
  const last = first;
  while (first > 0 && masked[lines[first - 1].start + lines[first - 1].indent] === "@") first -= 1;
  return first === last ? "" : joinTokens(tokensWithin(tokens, lines[first].start, start));
}

/** Reads one parameter as its name, its type, and whatever a match must not ignore. */
function readParameter(tokens: Token[]): { name?: string; type: string; fixed: string } {
  const nameIndex = tokens[0]?.text === "*" || tokens[0]?.text === "**" ? 1 : 0;
  if (tokens[nameIndex]?.kind !== "identifier") return { type: "", fixed: joinTokens(tokens) };
  const rest = tokens.slice(nameIndex + 1);
  const equals = rest.findIndex((token) => token.text === "=");
  const annotation = equals === -1 ? rest : rest.slice(0, equals);
  return { name: tokens[nameIndex].text, type: joinTokens(annotation.slice(1)), fixed: `${nameIndex === 1 ? tokens[0].text : ""}_${equals === -1 ? "" : ` = ${joinTokens(rest.slice(equals + 1))}`}` };
}

export function extractPythonFunctions(path: string, text: string): { functions: FunctionCandidate[]; skipped: SkippedFunction[]; diagnostics: Diagnostic[] } {
  const functions: FunctionCandidate[] = [];
  const skipped: SkippedFunction[] = [];
  const tokens = lex(text, "python");
  const masked = maskSource(text, tokens);
  const lineOf = lineCounter(text);
  const pairs = bracketPairs(masked);
  const lines = statementLines(text, tokens, pairs);
  const ends = blockEnds(lines, text.length);
  const open: Array<{ kind: "class" | "def"; name: string; end: number }> = [];
  for (const match of masked.matchAll(/^([ \t]*)(?:(async[ \t]+)?def[ \t]+([\p{L}_][\p{L}\p{N}_]*)[ \t]*(?:\[[^\]]*\])?[ \t]*\(|class[ \t]+([\p{L}_][\p{L}\p{N}_]*))/gmu)) {
    const boundary = ends.get(match.index);
    if (boundary === undefined) continue;
    while (open.length > 0 && open[open.length - 1].end <= match.index) open.pop();
    const start = match.index + match[1].length;
    const insideFunction = open.some((block) => block.kind === "def");
    const container = open.filter((block) => block.kind === "class").map((block) => block.name).join(".");
    if (match[4]) { open.push({ kind: "class", name: match[4], end: boundary }); continue; }
    const name = match[3];
    open.push({ kind: "def", name, end: boundary });
    // A function inside another function is compared as part of it.
    if (insideFunction) continue;
    const skip = (reason: string): void => { skipped.push({ name, startLine: lineOf(start), endLine: lineOf(Math.max(start, boundary - 1)), reason }); };
    if (/^__.*__$/.test(name)) { skip("special method"); continue; }
    const parenthesis = match.index + match[0].length - 1;
    const close = pairs.get(parenthesis);
    const tail = close === undefined ? undefined : /^\s*(->[^\n]*?)?\s*:(?=[ \t]*(?:\r?\n|\S|$))/.exec(masked.slice(close + 1, close + 2000));
    if (close === undefined || !tail) { skip("unsupported signature"); continue; }
    const headerEnd = close + 1 + tail[0].length;
    const body = tokensWithin(tokens, headerEnd, boundary);
    const end = body.at(-1)?.end;
    if (end === undefined) { skip("no function body found"); continue; }
    const parameters = splitParameters(tokensWithin(tokens, parenthesis + 1, close)).map(readParameter);
    const parameterNames = parameters.flatMap((parameter) => parameter.name ?? []);
    const source = withLayout(text, body);
    const laidOut = withoutDocstring(renameParameters(source, parameterNames, "python", localNames(withoutDocstring(source), parameterNames)));
    const decorators = decoratorsBefore(masked, tokens, lines, match.index);
    const receiver = container !== "" && !decorators.includes("@ staticmethod");
    const usesOwner = container !== "" && laidOut.some((token) => ["super", "__class__"].includes(token.text) || /^__(?!param_|local_)\w*[^_]_?$/.test(token.text) || (receiver && /\b__param_0\b/.test(token.text)));
    const canonical = joinTokens(laidOut);
    const shape: Signature = {
      parameters: parameters.map((parameter) => parameter.type),
      returns: joinTokens(lex(tail[1] ? text.slice(close + 1, headerEnd - 1) : "", "python")).replace(/^-> /, ""),
      fixed: [parameters.map((parameter) => parameter.fixed).join(","), match[2] ? "async" : "sync", decorators].join(":"),
      generics: "",
      owner: usesOwner ? container : "",
      ownerScope: usesOwner ? path : "",
    };
    const signature = signatureText(shape);
    const access = name.startsWith("_") || /(?:^|\.)_/.test(container) ? "convention" : "public";
    functions.push({
      name,
      path,
      startLine: lineOf(start),
      endLine: lineOf(end - 1),
      start,
      end,
      exported: access === "public",
      access,
      container,
      nested: false,
      language: "python",
      parameterCount: parameterNames.length,
      signature,
      shape,
      fingerprint: fingerprintOf(signature, canonical),
      bodyFingerprint: fingerprintOf("", canonical),
      normalizedBody: joinTokens(laidOut.filter((token) => token.kind !== "layout")),
      trivial: isTrivialBody(laidOut) || laidOut.filter((token) => token.kind !== "layout").every((token) => token.text === "pass"),
    });
  }
  return { functions, skipped, diagnostics: [] };
}
