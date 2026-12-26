import { posix } from "node:path";
import type { FunctionCandidate } from "../types";

/** Package-private Go helpers can only be reused in their own package. */
export function isPrivateGoHelper(fn: FunctionCandidate): boolean {
  return fn.language === "go" && !fn.exported && !!fn.goPackage && !["_", "init", "main"].includes(fn.name);
}

export function canReusePrivateGoHelper(target: FunctionCandidate, candidate: FunctionCandidate): boolean {
  return isPrivateGoHelper(candidate)
    && target.language === "go"
    && target.goPackage === candidate.goPackage
    && posix.dirname(target.path) === posix.dirname(candidate.path)
    // A test helper is not compiled into the production package.
    && (!candidate.path.endsWith("_test.go") || target.path.endsWith("_test.go"));
}
