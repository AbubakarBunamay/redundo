import type { Finding, FunctionCandidate, MatchKind, Signature } from "./types";
import { compareText } from "./order";
import { readableType } from "./languages/lexer";

export interface MatchOptions {
  /** Report the same body with one stated difference. */
  likely?: boolean;
  /** Report similar code when nothing better matches. */
  near?: boolean;
}

const NEAR_THRESHOLD = 0.72;
// Short methods, short functions for one specific type, and ordinary test methods are often repeated on purpose.
const MIN_TOKENS = 20;
const MIN_TEST_METHOD_TOKENS = 100;
// Here a different type often means nothing at runtime, so even short copies are worth showing.
const LOOSELY_TYPED = new Set(["typescript", "javascript", "python"]);
const TEST_PATH = /(?:^|\/)(?:tests?|__tests__|specs?|testdata)\/|(?:^|\/)test_[^/]*$|[._-](?:test|tests|spec)\.[^/]*$/;
const SUMMARIES: Record<MatchKind, string> = {
  exact: "Same canonical function body after supported renaming; review types, imports, side effects, and requirements before reusing.",
  likely: "Same canonical function body, with the difference shown; check that it does not matter before reusing.",
  near: "Similar canonical syntax; this is an opt-in ranking signal, not a claim of equivalence. Review the differences carefully.",
};

function referenceOf(fn: FunctionCandidate) {
  return { path: fn.path, name: fn.name, startLine: fn.startLine, endLine: fn.endLine };
}

function tokenSet(body: string): Set<string> { return new Set(body.toLowerCase().split(/[^a-z0-9_$]+/).filter(Boolean)); }

function similarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return shared / (a.size + b.size - shared);
}

function compareCandidates(left: FunctionCandidate, right: FunctionCandidate): number {
  // A helper that can be reused as it is comes before one that has to be moved or exported first.
  return Number(TEST_PATH.test(left.path)) - Number(TEST_PATH.test(right.path)) || Number(right.exported) - Number(left.exported) || compareText(left.path, right.path) || left.startLine - right.startLine || compareText(left.name, right.name);
}

function typesOf(types: string[]): string { return `(${types.map((type) => type || "untyped").join(", ")})`; }

/** Shortens `class Report extends Page implements Sized` to `class Report`. */
function ownerName(owner: string): string {
  return owner ? /^(?:\w+ )*?(?:class|mixin|trait|enum|interface|extension) [\w$]+/.exec(owner)?.[0] ?? owner : "nothing outside it";
}

/** Names the one kind of difference between two signatures, or returns nothing when there are none or several. */
function describeDifference(target: Signature, existing: Signature, readable: (type: string) => string): string[] | undefined {
  const types: string[] = [];
  if (target.parameters.join() !== existing.parameters.join()) types.push(`takes ${typesOf(target.parameters.map(readable))} instead of ${typesOf(existing.parameters.map(readable))}`);
  if (target.returns !== existing.returns) {
    types.push(!existing.returns ? `declares that it returns ${readable(target.returns)}; the existing one declares nothing`
      : !target.returns ? `declares no return type; the existing one returns ${readable(existing.returns)}`
        : `returns ${readable(target.returns)} instead of ${readable(existing.returns)}`);
  }
  if (target.generics !== existing.generics) types.push(`has type parameters ${target.generics || "(none)"} instead of ${existing.generics || "(none)"}`);
  const owners = target.owner !== existing.owner ? [`depends on ${ownerName(target.owner)} instead of ${ownerName(existing.owner)}`]
    : target.ownerScope !== existing.ownerScope ? [`depends on a different ${ownerName(target.owner)}, declared elsewhere`] : [];
  if (types.length > 0 && owners.length > 0) return undefined;
  return types.length > 0 ? types : owners.length > 0 ? owners : undefined;
}

function isTypeScript(fn: FunctionCandidate): boolean { return fn.language === "typescript" || fn.language === "javascript"; }

/** Decides whether a function is long enough for a match with a difference to mean something. */
function isSizeable(fn: FunctionCandidate, sameOwner: boolean): boolean {
  if (sameOwner && LOOSELY_TYPED.has(fn.language)) return true;
  return fn.normalizedBody.split(" ").length >= (!sameOwner && TEST_PATH.test(fn.path) ? MIN_TEST_METHOD_TOKENS : MIN_TOKENS);
}

/** Says what reuse would take when the existing helper is not public or belongs to the tests. */
export function accessNote(existing: FunctionCandidate, target?: FunctionCandidate): string | undefined {
  if (target && TEST_PATH.test(existing.path) && !TEST_PATH.test(target.path)) return "only in test code. Move it before reusing.";
  const sameFile = target?.path === existing.path;
  const directory = (path: string): string => path.slice(0, path.lastIndexOf("/") + 1);
  switch (existing.access) {
    case "public": return undefined;
    case "convention": return sameFile ? undefined : "its name marks it as private. Check with its owner, or rename it, before reusing it elsewhere.";
    case "package": return target && directory(target.path) === directory(existing.path) ? undefined : "private to its package. Export or move it before reusing.";
    case "file": return sameFile ? undefined : "private to its file. Export or move it before reusing.";
    case "class": return sameFile && target?.container === existing.container ? undefined : "private to its class. Make it accessible or move it before reusing.";
  }
}

/** Looks up existing helpers by content, so a scan does not compare every function with every other one. */
export class HelperIndex {
  private readonly byFingerprint = new Map<string, FunctionCandidate[]>();
  private readonly byBody = new Map<string, FunctionCandidate[]>();
  private readonly bySignature = new Map<string, FunctionCandidate[]>();
  private readonly tokens = new Map<FunctionCandidate, Set<string>>();

  constructor(helpers: FunctionCandidate[], private readonly bothNew = false) {
    const add = (index: Map<string, FunctionCandidate[]>, key: string, helper: FunctionCandidate): void => {
      const list = index.get(key);
      if (list) list.push(helper); else index.set(key, [helper]);
    };
    for (const helper of helpers) {
      if (helper.trivial || helper.nested) continue;
      add(this.byFingerprint, `${helper.language}:${helper.fingerprint}`, helper);
      add(this.byBody, `${helper.language}:${helper.bodyFingerprint}`, helper);
      add(this.bySignature, `${helper.language}:${helper.signature}`, helper);
    }
  }

  find(target: FunctionCandidate, kind: MatchKind, accept: (helper: FunctionCandidate) => boolean = () => true): Finding | undefined {
    if (target.trivial) return undefined;
    const usable = (helper: FunctionCandidate): boolean => helper !== target && accept(helper);
    if (kind === "exact") {
      const match = this.byFingerprint.get(`${target.language}:${target.fingerprint}`)?.filter((helper) => usable(helper) && helper.shape.ownerScope === target.shape.ownerScope).sort(compareCandidates)[0];
      return match && this.finding(target, match, kind, 1, []);
    }
    if (kind === "likely") {
      const matches = this.byBody.get(`${target.language}:${target.bodyFingerprint}`)?.filter((helper) => usable(helper) && helper.shape.fixed === target.shape.fixed && helper.parameterCount === target.parameterCount) ?? [];
      for (const match of matches.sort(compareCandidates)) {
        const differences = describeDifference(target.shape, match.shape, isTypeScript(target) ? (type) => type : readableType);
        const sameOwner = target.shape.owner === match.shape.owner && target.shape.ownerScope === match.shape.ownerScope;
        if (differences && isSizeable(target, sameOwner)) return this.finding(target, match, kind, undefined, differences);
      }
      return undefined;
    }
    const best = (this.bySignature.get(`${target.language}:${target.signature}`) ?? []).filter(usable)
      .map((helper) => ({ helper, score: similarity(this.tokensOf(target), this.tokensOf(helper)) }))
      .filter((item) => item.score >= NEAR_THRESHOLD && this.tokensOf(item.helper).size >= 4)
      .sort((left, right) => right.score - left.score || compareCandidates(left.helper, right.helper))[0];
    return best && this.finding(target, best.helper, kind, best.score, ["Canonical token sequences are similar but not identical."]);
  }

  private tokensOf(fn: FunctionCandidate): Set<string> {
    const known = this.tokens.get(fn) ?? tokenSet(fn.normalizedBody);
    this.tokens.set(fn, known);
    return known;
  }

  private finding(target: FunctionCandidate, match: FunctionCandidate, matchKind: MatchKind, score: number | undefined, differences: string[]): Finding {
    const note = accessNote(match, target);
    return {
      ruleId: "duplicate-helper",
      matchKind,
      language: target.language,
      changed: referenceOf(target),
      existing: referenceOf(match),
      bothNew: this.bothNew,
      ...(note ? { note } : {}),
      evidence: { summary: SUMMARIES[matchKind], fingerprint: target.fingerprint, signature: target.signature, ...(score === undefined ? {} : { score }), differences },
    };
  }
}

/** Compares one function with a list of helpers and returns the strongest match. */
export function findMatches(target: FunctionCandidate, existing: FunctionCandidate[], options: MatchOptions = {}): Finding | undefined {
  const index = new HelperIndex(existing);
  return index.find(target, "exact") ?? (options.likely ? index.find(target, "likely") : undefined) ?? (options.near ? index.find(target, "near") : undefined);
}
