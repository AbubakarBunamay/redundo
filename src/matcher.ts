import type { Finding } from "./types";
import type { FunctionCandidate } from "./types";

function referenceOf(fn: FunctionCandidate) {
  return { path: fn.path, name: fn.name, startLine: fn.startLine, endLine: fn.endLine };
}

function similarity(left: string, right: string): number {
  const a = new Set(left.toLowerCase().split(/[^a-z0-9_$]+/).filter(Boolean));
  const b = new Set(right.toLowerCase().split(/[^a-z0-9_$]+/).filter(Boolean));
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return shared / new Set([...a, ...b]).size;
}

export function findMatches(target: FunctionCandidate, existing: FunctionCandidate[], near = false): Finding | undefined {
  if (target.trivial) return undefined;
  const candidates = existing.filter((candidate) => !candidate.trivial && candidate.language === target.language && candidate.signature === target.signature);
  const exact = candidates.filter((candidate) => candidate.fingerprint === target.fingerprint).sort(compareCandidates)[0];
  if (exact) return makeFinding(target, exact, "exact", 1);
  if (!near) return undefined;
  const ranked = candidates.map((candidate) => ({ candidate, score: similarity(target.normalizedBody, candidate.normalizedBody) }))
    .filter((item) => item.score >= 0.72 && item.candidate.normalizedBody.split(/[^a-z0-9_$]+/).filter(Boolean).length >= 4)
    .sort((left, right) => right.score - left.score || compareCandidates(left.candidate, right.candidate))[0];
  if (!ranked) return undefined;
  const differences = target.normalizedBody === ranked.candidate.normalizedBody ? [] : ["Canonical token sequences are similar but not identical."];
  return makeFinding(target, ranked.candidate, "near", ranked.score, differences);
}

function compareCandidates(left: FunctionCandidate, right: FunctionCandidate): number {
  return `${left.path}\0${left.name}\0${left.startLine}`.localeCompare(`${right.path}\0${right.name}\0${right.startLine}`);
}

function makeFinding(target: FunctionCandidate, match: FunctionCandidate, matchKind: "exact" | "near", score: number, differences: string[] = []): Finding {
  return {
    ruleId: "duplicate-helper",
    matchKind,
    language: target.language,
    changed: referenceOf(target),
    existing: referenceOf(match),
    evidence: {
      summary: matchKind === "exact" ? "Same canonical function body after supported parameter renaming; review types, imports, side effects, and requirements before reusing." : "Similar canonical syntax; this is an opt-in ranking signal, not a claim of equivalence. Review the differences carefully.",
      fingerprint: target.fingerprint,
      signature: target.signature,
      score,
      differences,
    },
  };
}

export const findExactMatches = (target: FunctionCandidate, existing: FunctionCandidate[]) => findMatches(target, existing, false);
