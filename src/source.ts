import { readBlobs, type Snapshot } from "./git";
import { extractSource } from "./languages";
import type { ExtractedSource } from "./languages";
import type { Diagnostic } from "./types";

/** The usual markers that code generators write at the top of a file. */
export const GENERATED = /^\s*(?:\/\/|\/?\*+|#|--|<!--)\s*(?:.*@generated\b|GENERATED CODE\b|(?:Code |This (?:file|code) (?:is|was) )?(?:auto(?:matically)?[- ]?)?generated (?:by|from|using|with)\b)/im;

/** Reads and parses the given paths from a snapshot, each at most once. */
export function extractSnapshot(cwd: string, snapshot: Snapshot, paths: string[], maxFileBytes: number, diagnostics: Diagnostic[]): Map<string, ExtractedSource> {
  const blobs = readBlobs(cwd, paths.flatMap((path) => snapshot.get(path) ?? []), maxFileBytes);
  const result = new Map<string, ExtractedSource>();
  let generated = 0;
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
    if (GENERATED.test(text.text.slice(0, 2000))) { generated += 1; continue; }
    const extracted = extractSource(path, text.text);
    diagnostics.push(...extracted.diagnostics);
    result.set(path, extracted);
  }
  if (generated > 0) diagnostics.push({ code: "SKIPPED_GENERATED", severity: "info", message: `Skipped ${generated} ${generated === 1 ? "file that says it is" : "files that say they are"} generated.` });
  return result;
}
