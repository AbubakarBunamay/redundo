import { createHash } from "node:crypto";
import type { Language, Signature } from "../types";

export type TextLanguage = Exclude<Language, "typescript" | "javascript">;

export interface Token {
  kind: "identifier" | "number" | "string" | "operator" | "layout";
  text: string;
  start: number;
  end: number;
}

// Longest first, so that "a ++ b" and "a + + b" never become the same token stream.
const OPERATORS = [
  "<<=", ">>=", "===", "!==", "**=", "//=", "??=", "...", "..=", "<=>", "?->", "&&=", "||=", "&^=",
  "->", "=>", "::", "==", "!=", "<=", ">=", "&&", "||", "++", "--", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", ".=", "~/",
  "<<", ">>", "**", "//", "??", "?.", ":=", "<-", "..", "&^",
];

const IDENTIFIER = /[\p{L}_$][\p{L}\p{N}_$]*/uy;
const NUMBER = /\d(?:[\w.]*\w)?/y;

function matchAt(pattern: RegExp, text: string, index: number): string | undefined {
  pattern.lastIndex = index;
  return pattern.exec(text)?.[0];
}

function commentEnd(text: string, index: number, language: TextLanguage): number | undefined {
  const current = text[index];
  const next = text[index + 1];
  const lineEnd = (): number => {
    const end = text.indexOf("\n", index);
    return end === -1 ? text.length : end;
  };
  if (language === "python") return current === "#" ? lineEnd() : undefined;
  const phpLineEnd = (): number => {
    const close = text.indexOf("?>", index);
    return close === -1 ? lineEnd() : Math.min(close, lineEnd());
  };
  if (language === "php" && current === "#" && next !== "[") return phpLineEnd();
  if (current !== "/") return undefined;
  if (next === "/") return language === "php" ? phpLineEnd() : lineEnd();
  if (next !== "*") return undefined;
  const nested = language === "rust" || language === "dart";
  let depth = 1;
  let cursor = index + 2;
  while (cursor < text.length) {
    if (text.startsWith("*/", cursor)) { cursor += 2; depth -= 1; if (depth === 0) return cursor; continue; }
    if (nested && text.startsWith("/*", cursor)) { cursor += 2; depth += 1; continue; }
    cursor += 1;
  }
  return text.length;
}

type Interpolation = "${" | "{";
const MAX_INTERPOLATION_LENGTH = 2000;
const MAX_INTERPOLATION_DEPTH = 16;

/** Finds the end of a quoted literal. One that cannot span lines ends at the line break when it is unterminated. */
function quotedEnd(text: string, open: number, quote: string, escapes: boolean, multiline: boolean, interpolation?: Interpolation): number {
  let cursor = open + quote.length;
  let nested = interpolation;
  while (cursor < text.length) {
    if (escapes && text[cursor] === "\\") { cursor += 2; continue; }
    if (text.startsWith(quote, cursor)) return cursor + quote.length;
    if (!multiline && text[cursor] === "\n") return cursor;
    if (nested === "{" && text.startsWith("{{", cursor)) { cursor += 2; continue; }
    if (nested && text.startsWith(nested, cursor)) {
      const end = interpolationEnd(text, cursor + nested.length, nested, quote, cursor + MAX_INTERPOLATION_LENGTH, 0);
      if (end !== undefined) { cursor = end; continue; }
      // Read a malformed interpolation as plain text instead of retrying it at every later position.
      nested = undefined;
    }
    cursor += 1;
  }
  return text.length;
}

/** Skips an interpolated expression, which may contain quotes of its own. Returns undefined when it is malformed. */
function interpolationEnd(text: string, start: number, interpolation: Interpolation, outer: string, limit: number, level: number): number | undefined {
  let depth = 1;
  let cursor = start;
  while (cursor < text.length && cursor < limit) {
    const current = text[cursor];
    // Before Python 3.12 the outer quote always closes the literal, even inside braces.
    if (interpolation === "{" && text.startsWith(outer, cursor)) return undefined;
    if (current === "\n" && outer.length === 1) return undefined;
    if (current === "\"" || current === "'") {
      const end = nestedQuoteEnd(text, cursor, interpolation, limit, level + 1);
      if (end === undefined) return undefined;
      cursor = end;
      continue;
    }
    if (current === "{") depth += 1;
    if (current === "}" && --depth === 0) return cursor + 1;
    cursor += 1;
  }
  return undefined;
}

function nestedQuoteEnd(text: string, open: number, interpolation: Interpolation, limit: number, level: number): number | undefined {
  if (level > MAX_INTERPOLATION_DEPTH) return undefined;
  const quote = text[open];
  let cursor = open + 1;
  while (cursor < text.length && cursor < limit) {
    if (text[cursor] === "\\") { cursor += 2; continue; }
    if (text[cursor] === quote) return cursor + 1;
    if (interpolation === "${" && text.startsWith("${", cursor)) {
      const end = interpolationEnd(text, cursor + 2, interpolation, quote, limit, level);
      if (end === undefined) return undefined;
      cursor = end;
      continue;
    }
    cursor += 1;
  }
  return undefined;
}

function stringEnd(text: string, index: number, language: TextLanguage): number | undefined {
  const triple = (open: number): string | undefined => ["\"\"\"", "'''"].find((quote) => text.startsWith(quote, open));
  if (language === "python") {
    const prefix = matchAt(/(?:[rR][bBfF]?|[bBfF][rR]?|[uU])?(?=["'])/y, text, index);
    if (prefix === undefined) return undefined;
    const open = index + prefix.length;
    return quotedEnd(text, open, triple(open) ?? text[open], true, triple(open) !== undefined, /f/i.test(prefix) ? "{" : undefined);
  }
  if (language === "dart") {
    const raw = text[index] === "r" && /["']/.test(text[index + 1] ?? "");
    const open = raw ? index + 1 : index;
    if (text[open] !== "\"" && text[open] !== "'") return undefined;
    return quotedEnd(text, open, triple(open) ?? text[open], !raw, triple(open) !== undefined, raw ? undefined : "${");
  }
  if (language === "rust") {
    const raw = matchAt(/b?r#*"/y, text, index);
    if (raw) return quotedEnd(text, index + raw.length - 1, `"${"#".repeat(raw.split("#").length - 1)}`, false, true);
    if (text.startsWith("b\"", index)) return quotedEnd(text, index + 1, "\"", true, true);
    if (text[index] === "'") {
      // A quote that is not a complete character literal is a lifetime such as 'a.
      const character = matchAt(/'(?:\\(?:u\{[^}]*\}|x[0-9a-fA-F]{2}|.)|[^\\'\n])'/uy, text, index);
      return character ? index + character.length : undefined;
    }
  }
  if (language === "php") {
    const heredoc = /<<<[ \t]*(["']?)([A-Za-z_]\w*)\1[^\n]*\n/y;
    heredoc.lastIndex = index;
    const open = heredoc.exec(text);
    if (open) {
      const close = new RegExp(`^[ \\t]*${open[2]}\\b`, "gm");
      close.lastIndex = index + open[0].length;
      const end = close.exec(text);
      return end ? end.index + end[0].length : text.length;
    }
  }
  const current = text[index];
  if (current === "\"" || current === "'") return quotedEnd(text, index, current, true, language === "php" || language === "rust");
  if (current === "`" && language === "go") return quotedEnd(text, index, "`", false, true);
  if (current === "`" && language === "php") return quotedEnd(text, index, "`", true, true);
  return undefined;
}

/** Returns where PHP code resumes after HTML, or the end of the file. */
function phpCodeStart(text: string, from: number): number {
  const open = /<\?(?:php\b|=)/gi;
  open.lastIndex = from;
  const match = open.exec(text);
  return match ? match.index + match[0].length : text.length;
}

/** Splits source into tokens. Comments and whitespace are dropped; literals are kept verbatim. */
export function lex(text: string, language: TextLanguage): Token[] {
  const tokens: Token[] = [];
  let index = language === "php" && text.includes("<?") ? phpCodeStart(text, 0) : 0;
  while (index < text.length) {
    if (language === "php" && text.startsWith("?>", index)) {
      // HTML between PHP blocks is output, so it is kept as one literal.
      const end = phpCodeStart(text, index);
      tokens.push({ kind: "string", text: text.slice(index, end), start: index, end });
      index = end;
      continue;
    }
    if (/\s/.test(text[index])) { index += 1; continue; }
    const comment = commentEnd(text, index, language);
    if (comment !== undefined) { index = comment; continue; }
    const literal = stringEnd(text, index, language);
    let kind: Token["kind"];
    let end: number;
    if (literal !== undefined) { kind = "string"; end = Math.min(literal, text.length); }
    else {
      const identifier = matchAt(IDENTIFIER, text, index);
      const number = identifier ? undefined : matchAt(NUMBER, text, index);
      if (identifier) { kind = "identifier"; end = index + identifier.length; }
      else if (number) { kind = "number"; end = index + number.length; }
      else { kind = "operator"; end = index + (OPERATORS.find((operator) => text.startsWith(operator, index))?.length ?? 1); }
    }
    tokens.push({ kind, text: text.slice(index, end), start: index, end });
    index = end;
  }
  return tokens;
}

/** Returns the tokens that lie entirely inside a range. Tokens are ordered, so the range is found by bisection. */
export function tokensWithin(tokens: Token[], from: number, to: number): Token[] {
  const firstAtOrAfter = (position: number): number => {
    let low = 0;
    let high = tokens.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (tokens[middle].start < position) low = middle + 1; else high = middle;
    }
    return low;
  };
  return tokens.slice(firstAtOrAfter(from), firstAtOrAfter(to)).filter((token) => token.end <= to);
}

/** Blanks comments and literals while keeping every offset and line break, so headers can be matched safely. */
export function maskSource(text: string, tokens: Token[]): string {
  const blank = (value: string): string => value.includes("\n") ? value.replace(/[^\n]/g, " ") : " ".repeat(value.length);
  let result = "";
  let cursor = 0;
  for (const token of tokens) {
    result += blank(text.slice(cursor, token.start));
    result += token.kind === "string" ? blank(token.text) : token.text;
    cursor = token.end;
  }
  return result + blank(text.slice(cursor));
}

/** Maps each opening bracket to the one that closes it. Brackets around a mismatch are left out. */
export function bracketPairs(masked: string): Map<number, number> {
  const closers: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
  const pairs = new Map<number, number>();
  let stack: number[] = [];
  for (const { 0: current, index } of masked.matchAll(/[()[\]{}]/g)) {
    if (closers[current]) { stack.push(index); continue; }
    const open = stack.pop();
    if (open === undefined) continue;
    if (closers[masked[open]] === current) pairs.set(open, index); else stack = [];
  }
  return pairs;
}

export function splitParameters(tokens: Token[]): Token[][] {
  const result: Token[][] = [];
  let current: Token[] = [];
  let depth = 0;
  for (const token of tokens) {
    if (["(", "[", "{", "<"].includes(token.text)) depth += 1;
    if ([")", "]", "}", ">"].includes(token.text)) depth -= 1;
    if (token.text === ">>") depth -= 2;
    if (token.text === "," && depth <= 0) { result.push(current); current = []; continue; }
    current.push(token);
  }
  if (current.length > 0) result.push(current);
  return result;
}

/** Rewrites names in an expression, leaving nested quoted text alone. */
function renameExpression(expression: string, names: Map<string, string>): string {
  return expression.split(/("[^"]*"|'[^']*')/).map((part, index) => index % 2 === 1 ? part
    : part.replace(/(?<![\p{L}\p{N}_$.])[\p{L}_$][\p{L}\p{N}_$]*/gu, (name) => names.get(name) ?? name)).join("");
}

/** Finds where the expression in an f-string field ends and its conversion or format text begins. */
function fieldExpressionEnd(field: string): number {
  let depth = 0;
  let quote = "";
  for (let index = 0; index < field.length; index += 1) {
    const current = field[index];
    if (quote) { if (current === quote) quote = ""; continue; }
    if (current === "\"" || current === "'") quote = current;
    else if ("([".includes(current)) depth += 1;
    else if (")]".includes(current)) depth -= 1;
    else if (depth === 0 && (current === ":" || (current === "!" && field[index + 1] !== "="))) return index;
  }
  return field.length;
}

function renamePythonField(whole: string, names: Map<string, string>): string {
  if (whole === "{{" || whole === "}}") return whole;
  const field = whole.slice(1, -1);
  const end = fieldExpressionEnd(field);
  const expression = field.slice(0, end);
  // `{name=}` prints the name itself, so the original text matters.
  const printed = /(?<![=!<>])=\s*$/.test(expression) ? `|${expression}` : "";
  return `{${renameExpression(expression, names)}${printed}${field.slice(end)}}`;
}

/** Rewrites names used inside interpolated literals, which are references rather than text. */
function renameInLiteral(literal: string, names: Map<string, string>, language: TextLanguage, inMacro: boolean): string {
  if (language === "python") return /^[rRbB]?[fF]/.test(literal) ? literal.replace(/\{\{|\}\}|\{[^{}]*\}/g, (whole) => renamePythonField(whole, names)) : literal;
  // Only macros such as format! read names from a literal.
  if (language === "rust") return inMacro ? literal.replace(/(?<!\{)\{[A-Za-z_]\w*/g, (whole) => `{${names.get(whole.slice(1)) ?? whole.slice(1)}`) : literal;
  if (language === "dart" && !literal.startsWith("r")) {
    return literal.replace(/(?<!\\)\$\{[^{}]*\}/g, (whole) => `\${${renameExpression(whole.slice(2, -1), names)}}`)
      .replace(/(?<!\\)\$([A-Za-z_]\w*)/g, (whole, name: string) => names.has(name) ? `$${names.get(name)}` : whole);
  }
  if (language === "php" && (literal.startsWith("\"") || literal.startsWith("<<<")) && !/^<<<[ \t]*'/.test(literal)) return literal.replace(/(?<!\\)\$[A-Za-z_]\w*/g, (name) => names.get(name) ?? name);
  return literal;
}

/** True when an identifier names a member, label, or field instead of referring to a parameter. */
function isNameOnly(tokens: Token[], index: number, brackets: string[], language: TextLanguage): boolean {
  const previous = tokens[index - 1]?.text;
  const next = tokens[index + 1]?.text;
  if (previous === "." || previous === "?." || previous === "->" || previous === "?->" || previous === "::") return true;
  if (language === "python") return next === "=" && brackets.at(-1) === "(" && (previous === "(" || previous === ",");
  return language !== "php" && next === ":" && (previous === "(" || previous === "," || previous === "{");
}

export function renameParameters(tokens: Token[], parameters: string[], language: TextLanguage, locals: string[] = []): Token[] {
  const names = new Map([...locals.map((name, index) => [name, `__local_${index}`] as const), ...parameters.map((name, index) => [name, `__param_${index}`] as const)]);
  const brackets: string[] = [];
  return tokens.map((token, index) => {
    const previous = tokens[index - 1];
    if (["(", "[", "{"].includes(token.text)) {
      const struct = token.text === "{" && previous?.kind === "identifier" && /^[A-Z]/.test(previous.text);
      const macro = language === "rust" && previous?.text === "!" && tokens[index - 2]?.kind === "identifier";
      brackets.push(struct ? "struct" : macro ? "macro" : token.text);
    }
    else if ([")", "]", "}"].includes(token.text)) brackets.pop();
    if (token.kind === "string") return { ...token, text: renameInLiteral(token.text, names, language, brackets.at(-1) === "macro") };
    const replacement = token.kind === "identifier" ? names.get(token.text) : undefined;
    if (!replacement) return token;
    if (isNameOnly(tokens, index, brackets, language)) {
      // `{ key: 1 }` can name a field or read a variable, so it only matches a function whose parameter has the same name.
      const ambiguous = (language === "go" || language === "dart") && tokens[index + 1]?.text === ":" && brackets.at(-1) !== "(";
      return ambiguous ? { ...token, text: `${token.text}|${replacement}` } : token;
    }
    // Rust's `Point { x }` names the field as well as the value.
    const shorthand = language === "rust" && brackets.at(-1) === "struct" && ["{", ","].includes(previous?.text ?? "") && [",", "}"].includes(tokens[index + 1]?.text ?? "}");
    return { ...token, text: shorthand ? `${token.text}: ${replacement}` : replacement };
  });
}

const MEMBER = "v(?:(?:\\.|->|::|\\?\\.|\\?->)v)*";
const list = (item: string): string => `(?:${item}(?:,${item})*)?,?`;
// A plain call may add constants. A call on an object must only pass names on, since `v.replace(/x/, "y")` is a real helper.
const TRIVIAL = new RegExp(`^(?:[-&*!]?(?:l|${MEMBER})(?:,(?:l|${MEMBER}))*|v\\((?:[*&]{0,2}(?:l|s|${MEMBER})(?:,[*&]{0,2}(?:l|s|${MEMBER}))?)?,?\\)|${MEMBER}\\(${list(`[*&]{0,2}${MEMBER}`)}\\))?$`);

/** Constants, plain member reads, and functions that only pass their arguments on are too small to be useful suggestions. */
export function isTrivialBody(tokens: Token[]): boolean {
  if (tokens.length > 60) return false;
  const body = tokens.filter((token) => token.kind !== "layout" && ![";", "return", "await"].includes(token.text));
  // Short text made of literals only, such as an empty list, is a constant.
  if (body.length <= 8 && body.every((token) => token.kind !== "identifier" && !token.text.includes("__param_"))) return true;
  // A literal that contains parameters builds a value, so on its own it is not a constant.
  return TRIVIAL.test(body.map((token) => token.kind === "operator" ? token.text : token.kind === "identifier" ? "v" : token.text.includes("__param_") ? "s" : "l").join(""));
}

export function joinTokens(tokens: Token[]): string { return tokens.map((token) => token.text).join(" "); }

/** Joins the parts of a signature into the text that exact matches compare. */
export function signatureText(shape: Signature): string {
  return [shape.parameters.length, shape.parameters.join(","), shape.returns, shape.fixed, shape.generics, shape.owner].join(":");
}

/** Prints a type read as tokens the way people write it, such as `Vec<u8>` instead of `Vec < u8 >`. */
export function readableType(type: string): string {
  return type.replace(/^(?:->|:) /, "").replace(/ ?(\.\.\.|::|\.|[<[(]) ?/g, "$1").replace(/ ([>\])]+|,)/g, "$1").replace(/([&?]) /g, "$1");
}

export function fingerprintOf(signature: string, canonical: string): string {
  return createHash("sha256").update(`${signature}\n${canonical}`).digest("hex");
}

export function lineCounter(text: string): (position: number) => number {
  const starts = [0];
  for (let index = text.indexOf("\n"); index !== -1; index = text.indexOf("\n", index + 1)) starts.push(index + 1);
  return (position) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (starts[middle] <= position) low = middle; else high = middle - 1;
    }
    return low + 1;
  };
}
