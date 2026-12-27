import { joinTokens, type Token } from "./lexer";

interface GoParameter { name: string; shape: string; }

const KEYWORDS = new Set("break default func interface select case defer go map struct chan else goto package switch const fallthrough if range type continue for import return var".split(" "));

function identifier(token?: Token): boolean {
  return token?.kind === "identifier" && !KEYWORDS.has(token.text);
}

function groupEnd(tokens: Token[], start: number): number | undefined {
  const close: Record<string, string> = { "(": ")", "[": "]", "{": "}" };
  if (!close[tokens[start]?.text]) return undefined;
  const stack: string[] = [];
  for (let index = start; index < tokens.length; index += 1) {
    const value = tokens[index].text;
    if (close[value]) stack.push(close[value]);
    else if ([")", "]", "}"].includes(value)) {
      if (stack.pop() !== value) return undefined;
      if (stack.length === 0) return index + 1;
    }
  }
  return undefined;
}

/** Recognizes the outer shape of a Go type without resolving names or type-checking.
 * Balanced nested type declarations are retained verbatim in the fingerprint. */
function typeEnd(tokens: Token[], start: number, depth = 0): number | undefined {
  if (depth > 64 || start >= tokens.length) return undefined;
  const next = (index: number): number | undefined => typeEnd(tokens, index, depth + 1);
  const value = tokens[start].text;
  if (value === "*" || value === "...") return next(start + 1);
  if (value === "[") {
    const end = groupEnd(tokens, start);
    return end === undefined ? undefined : next(end);
  }
  if (value === "map") {
    if (tokens[start + 1]?.text !== "[") return undefined;
    const end = groupEnd(tokens, start + 1);
    return end === undefined || end === start + 3 ? undefined : next(end);
  }
  if (value === "chan") return next(start + (tokens[start + 1]?.text === "<-" ? 2 : 1));
  if (value === "<-" && tokens[start + 1]?.text === "chan") return next(start + 2);
  if (value === "struct" || value === "interface") return tokens[start + 1]?.text === "{" ? groupEnd(tokens, start + 1) : undefined;
  if (value === "func") {
    if (tokens[start + 1]?.text !== "(") return undefined;
    const end = groupEnd(tokens, start + 1);
    if (end === undefined || end === tokens.length) return end;
    return tokens[end]?.text === "(" ? groupEnd(tokens, end) : next(end);
  }
  if (value === "(") {
    const end = groupEnd(tokens, start);
    if (end === undefined) return undefined;
    return next(start + 1) === end - 1 ? end : undefined;
  }
  if (!identifier(tokens[start]) || value === "_") return undefined;
  let end = start + 1;
  if (tokens[end]?.text === ".") {
    if (!identifier(tokens[end + 1]) || tokens[end + 1].text === "_") return undefined;
    end += 2;
  }
  if (tokens[end]?.text === "[") {
    const typeArgsEnd = groupEnd(tokens, end);
    if (typeArgsEnd === undefined || typeArgsEnd === end + 2) return undefined;
    end = typeArgsEnd;
  }
  return end;
}

function isType(tokens: Token[]): boolean { return tokens.length > 0 && typeEnd(tokens, 0) === tokens.length; }
function makeParameter(name: string, type: Token[]): GoParameter {
  return { name: name === "_" ? "" : name, shape: "_ " + joinTokens(type) };
}

/** Go parameter lists either have names throughout (a, b T), or no names at all (T, U).
 * Preserve unnamed types and expand shared named types before positional normalization.
 * Return undefined for ambiguous or unsupported lists rather than erase type information. */
export function normalizeGoParameters(parts: Token[][]): GoParameter[] | undefined {
  if (parts.every(isType)) return parts.map((part) => makeParameter("", part));
  const result: GoParameter[] = [];
  let sharedType: Token[] | undefined;
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index];
    if (!identifier(part[0])) return undefined;
    if (part.length > 1) {
      if (!isType(part.slice(1))) return undefined;
      sharedType = part.slice(1);
    } else if (!sharedType || sharedType[0].text === "...") return undefined;
    if (!sharedType) return undefined;
    result.unshift(makeParameter(part[0].text, sharedType));
  }
  return result;
}
