import type { Access, Diagnostic, FunctionCandidate, Signature, SkippedFunction } from "../types";
import { normalizeGoParameters } from "./go-parameters";
import { bracketPairs, fingerprintOf, isTrivialBody, joinTokens, lex, lineCounter, maskSource, renameParameters, signatureText, splitParameters, tokensWithin, type TextLanguage, type Token } from "./lexer";

type BraceLanguage = Exclude<TextLanguage, "python">;

// Each header stops at the opening parenthesis; parameters and return types are then read with balanced brackets.
const HEADERS: Record<BraceLanguage, RegExp> = {
  php: /(?<prefix>(?:\b(?:public|private|protected|static|final|abstract)\s+)*)\bfunction\s+(?:&\s*)?(?<name>[A-Za-z_]\w*)\s*\(/g,
  c: /(?<=^|[;}\n])[^\S\n]*(?<prefix>(?:[A-Za-z_]\w*[\s*]+){1,10}?)(?<name>[A-Za-z_]\w*)\s*\(/g,
  go: /(?<=^|\n)(?<prefix>func\s+(?:\([^)]*\)\s*)?)(?<name>[A-Za-z_]\w*)\s*(?:(?<generics>\[[^\]]*\])\s*)?\(/g,
  rust: /(?<=^|[;{}\n])[^\S\n]*(?<prefix>(?:pub(?:\s*\([^)]*\))?\s+)?(?:(?:const|async|unsafe)\s+)*fn\s+)(?<name>[A-Za-z_]\w*)\s*(?:(?<generics><[^(){}]*>)\s*)?\(/g,
  dart: /(?<=^|[;{}\n])[^\S\n]*(?<prefix>(?:(?:static|external)\s+)*(?:[A-Za-z_][\w.]*(?:<[^;{}()]*>)?\??\s+)?)(?<name>[A-Za-z_]\w*)\s*(?:(?<generics><[^;{}()]*>)\s*)?\(/g,
};
const TAILS: Record<BraceLanguage, RegExp> = {
  php: /^\s*(:[^{;]+)?\{/,
  c: /^\s*()\{/,
  go: /^((?:interface\s*\{\s*\}|struct\s*\{\s*\}|[^{\n])*)\{/,
  rust: /^([^{;]*)\{/,
  dart: /^\s*((?:async\*?|sync\*)?)\s*(?:\{|=>)/,
};
const NOT_FUNCTIONS = new Set(["if", "for", "while", "switch", "catch", "return", "else", "do", "sizeof", "assert"]);
const NOT_TYPES = /\b(?:return|else|await|new|throw|case|in|typedef|yield|goto)\b/;
const SELF_REFERENCES = new Set(["this", "super", "self", "Self", "$this", "static", "parent"]);
const DART_WORDS = new Set(("return if else for in while do switch case default break continue var final const late true false null new is as throw try catch on "
  + "finally rethrow await async yield assert int double bool num void dynamic when required").split(" "));

function parameterNameIndex(tokens: Token[], language: BraceLanguage): number {
  if (language === "rust") {
    const colon = tokens.findIndex((token) => token.text === ":");
    if (colon === -1) return tokens.findIndex((token) => token.text === "self");
    const name = tokens[colon - 1];
    return name?.kind === "identifier" && tokens.slice(0, colon - 1).every((token) => token.text === "mut") ? colon - 1 : -1;
  }
  const equals = tokens.findIndex((token) => token.text === "=");
  const last = (equals === -1 ? tokens.length : equals) - 1;
  if (tokens[last]?.kind !== "identifier") return -1;
  return language === "php" && !tokens[last].text.startsWith("$") ? -1 : last;
}

/** Reads the type from a Go receiver such as `s *Store`. */
function receiverType(receiver: string | undefined): string {
  return receiver?.trim().replace(/^\w+\s+(?=[*\w])/, "") ?? "";
}

function accessOf(language: BraceLanguage, name: string, prefix: string): Access {
  if (language === "c") return /\bstatic\b/.test(prefix) ? "file" : "public";
  if (language === "go") return /^\p{Lu}/u.test(name) ? "public" : "package";
  if (language === "rust") return /^pub\b/.test(prefix.trim()) ? "public" : "file";
  if (/\b(?:private|protected)\b/.test(prefix)) return "class";
  if (!name.startsWith("_")) return "public";
  return language === "dart" ? "file" : "convention";
}

interface Owner { name: string; start: number; end: number; }

/** Finds the types that own methods, since `this.x` means different things on different types. */
function findOwners(masked: string, pairs: Map<number, number>): Owner[] {
  const owners: Owner[] = [];
  for (const match of masked.matchAll(/\b(?:impl|class|trait|extension|mixin|enum|interface)\b[^;{}]{0,1000}\{/g)) {
    const start = match.index + match[0].length - 1;
    const end = pairs.get(start);
    if (end !== undefined) owners.push({ name: match[0].slice(0, -1).replace(/\s+/g, " ").trim(), start, end });
  }
  return owners;
}

/** Dart reads fields without `this`, so an unexplained lowercase name in a method may belong to its class. */
function readsImplicitMember(tokens: Token[], parameters: string[]): boolean {
  const known = new Set(parameters);
  return tokens.some((token, index) => {
    if (token.kind !== "identifier" || !/^[a-z_$]/.test(token.text) || DART_WORDS.has(token.text) || known.has(token.text)) return false;
    const previous = tokens[index - 1];
    const next = tokens[index + 1]?.text;
    if (previous?.text === "." || previous?.text === "?.") return false;
    if (next === ":" && (previous?.text === "(" || previous?.text === ",")) return false;
    const declared = ["=", ";", "in"].includes(next ?? "") && previous?.kind === "identifier" && !["return", "await", "in", "throw", "yield", "else", "is", "as", "case"].includes(previous.text);
    if (declared) known.add(token.text);
    return !declared;
  });
}

function arrowEnd(masked: string, start: number): number | undefined {
  let depth = 0;
  for (let index = start; index < masked.length; index += 1) {
    if ("([{".includes(masked[index])) depth += 1;
    if (")]}".includes(masked[index]) && --depth < 0) return undefined;
    if (masked[index] === ";" && depth === 0) return index;
  }
  return undefined;
}

export function extractTextFunctions(path: string, text: string, language: BraceLanguage): { functions: FunctionCandidate[]; skipped: SkippedFunction[]; diagnostics: Diagnostic[] } {
  const functions: FunctionCandidate[] = [];
  const skipped: SkippedFunction[] = [];
  const tokens = lex(text, language);
  const masked = maskSource(text, tokens);
  const lineOf = lineCounter(text);
  const pairs = bracketPairs(masked);
  let previousEnd = -1;
  const within = (from: number, to: number): Token[] => tokensWithin(tokens, from, to);
  let owners: Owner[] | undefined;
  const ownerOf = (position: number): string => (owners ??= findOwners(masked, pairs)).filter((owner) => owner.start < position && owner.end > position).at(-1)?.name ?? "";
  for (const match of masked.matchAll(HEADERS[language])) {
    const { name, prefix = "", generics = "" } = match.groups as { name: string; prefix?: string; generics?: string };
    if (NOT_FUNCTIONS.has(name) || NOT_TYPES.test(prefix)) continue;
    const start = match.index + (match[0].length - match[0].trimStart().length);
    // A function inside another function is not reachable from elsewhere.
    if (start < previousEnd) continue;
    const open = match.index + match[0].length - 1;
    const close = pairs.get(open);
    if (close === undefined) continue;
    const tail = TAILS[language].exec(masked.slice(close + 1, close + 2000));
    if (!tail) continue;
    const bodyStart = close + 1 + tail[0].length;
    const arrow = tail[0].endsWith("=>");
    const end = arrow ? arrowEnd(masked, bodyStart) : pairs.get(bodyStart - 1);
    if (end === undefined) {
      skipped.push({ name, startLine: lineOf(start), endLine: lineOf(bodyStart - 1), reason: "end of the function not found" });
      continue;
    }
    previousEnd = end;
    if (name === "main" || (language === "php" && name.startsWith("__"))) {
      skipped.push({ name, startLine: lineOf(start), endLine: lineOf(end), reason: name === "main" ? "program entry point" : "special method" });
      continue;
    }
    const parameters = splitParameters(within(open + 1, close)).filter((parameter) => !(language === "c" && parameter.length === 1 && parameter[0].text === "void"));
    const receiver = language === "go" ? /\(([^)]*)\)/.exec(prefix)?.[1] : undefined;
    const goParameters = language === "go" ? normalizeGoParameters(parameters) : undefined;
    const goReceiver = receiver ? normalizeGoParameters([lex(receiver, "go")]) : [];
    const nameIndexes = language === "go" ? [] : parameters.map((parameter) => parameterNameIndex(parameter, language));
    if ((language === "go" && (!goParameters || !goReceiver)) || nameIndexes.includes(-1)) {
      skipped.push({ name, startLine: lineOf(start), endLine: lineOf(end), reason: "unsupported parameters" });
      continue;
    }
    if (language === "c" && /^[ \t]*#/m.test(masked.slice(bodyStart, end))) {
      skipped.push({ name, startLine: lineOf(start), endLine: lineOf(end), reason: "uses preprocessor directives" });
      continue;
    }
    const normalizedGo = goParameters && [...(goReceiver ?? []), ...goParameters];
    const parameterNames = normalizedGo ? normalizedGo.map((parameter) => parameter.name) : parameters.map((parameter, index) => parameter[nameIndexes[index]].text);
    const shapes = normalizedGo ? normalizedGo.map((parameter) => parameter.shape) : parameters.map((parameter, index) => joinTokens(parameter.map((token, position) => position === nameIndexes[index] ? { ...token, text: "_" } : token)));
    const inner = within(bodyStart, end);
    const renamed = renameParameters(inner, parameterNames, language);
    const position = { start: bodyStart, end: bodyStart };
    const body: Token[] = arrow
      ? [{ kind: "identifier", text: "return", ...position }, ...renamed, { kind: "operator", text: ";", ...position }]
      : renamed;
    const normalizedBody = joinTokens(body);
    const returnType = joinTokens(lex([language === "c" || language === "dart" ? prefix : "", tail[1] ?? ""].join(" ").replace(/\b(?:static|inline|extern|external)\b/g, ""), language));
    const usesOwner = [...inner, ...lex(`${shapes.join(" ")} ${returnType}`, language)].some((token) => SELF_REFERENCES.has(token.text))
      || (language === "dart" && readsImplicitMember(inner, parameterNames));
    const modifiers = language === "rust" ? (prefix.match(/\b(?:async|unsafe|const)\b/g) ?? []).join(" ") : "";
    const container = language === "go" ? receiverType(receiver) : ownerOf(start);
    // Everything from "=" on is a default value, which must be equal even for a likely match.
    const [types, defaults] = [shapes.map((shape) => shape.split(" = ")[0]), shapes.map((shape) => shape.split(" = ").slice(1).join(" = "))];
    const owner = language === "go" ? container : usesOwner ? container : "";
    const shape: Signature = {
      parameters: (receiver ? types.slice(1) : types).map((type) => type.replace(/\s*:?\s*\b_(?=\s|$)\s*:?\s*/, " ").trim()),
      returns: returnType,
      fixed: [defaults.join(","), modifiers, language].join(":"),
      generics,
      owner,
      ownerScope: owner === "" || language === "rust" ? "" : language === "go" ? path.slice(0, path.lastIndexOf("/") + 1) : path,
    };
    const signature = signatureText(shape);
    const access = accessOf(language, name, prefix);
    functions.push({
      name,
      path,
      startLine: lineOf(start),
      endLine: lineOf(end),
      start,
      end,
      exported: access === "public",
      access,
      container,
      nested: false,
      language,
      parameterCount: shapes.length,
      signature,
      shape,
      fingerprint: fingerprintOf(signature, normalizedBody),
      bodyFingerprint: fingerprintOf("", normalizedBody),
      normalizedBody,
      trivial: isTrivialBody(body),
    });
  }
  return { functions, skipped, diagnostics: [] };
}
