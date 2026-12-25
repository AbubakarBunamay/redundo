import { readBlobs, type Snapshot } from "./git";
import { extractSource } from "./languages";
import type { Diagnostic, FunctionCandidate } from "./types";

/** Reads and parses the given paths from a snapshot, each at most once. */
export function extractSnapshot(cwd: string, snapshot: Snapshot, paths: string[], maxFileBytes: number, diagnostics: Diagnostic[]): Map<string, FunctionCandidate[]> {
  const blobs = readBlobs(cwd, paths.flatMap((path) => snapshot.get(path) ?? []), maxFileBytes);
  const result = new Map<string, FunctionCandidate[]>();
  for (const path of paths) {
    const text = blobs.get(snapshot.get(path) ?? "");
    if (text === undefined) {
      diagnostics.push({ code: "SNAPSHOT_READ_ERROR", severity: "error", path, message: "Could not read this file from the snapshot; it may be unmerged or missing from a partial clone." });
      continue;
    }
    if (text.tooLarge) {
      diagnostics.push({ code: "FILE_TOO_LARGE", severity: "warning", path, message: `Skipped because it exceeds the ${maxFileBytes}-byte source limit.` });
      continue;
    }
    const extracted = extractSource(path, text.text);
    diagnostics.push(...extracted.diagnostics);
    result.set(path, extracted.functions);
  }
  return result;
}
