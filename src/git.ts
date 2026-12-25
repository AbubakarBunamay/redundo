import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import type { ChangedFile, ChangedRange } from "./types";

const MAX_GIT_OUTPUT_BYTES = 256 * 1024 * 1024;
const MAX_BATCH_BYTES = 16 * 1024 * 1024;
const GIT_REDIRECT_VARIABLES = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_CEILING_DIRECTORIES",
] as const;

// A repository can name a command as its file monitor, and Git would run it while reading the index.
const SAFE_SETTINGS = ["-c", "core.fsmonitor=false"];

function gitEnvironment(): NodeJS.ProcessEnv {
  // Lazy fetching is off because a scan must never contact a server, even in a partial clone.
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_EXTERNAL_DIFF: "", GIT_CONFIG_NOSYSTEM: "1", GIT_NO_LAZY_FETCH: "1" };
  for (const variable of GIT_REDIRECT_VARIABLES) delete env[variable];
  return env;
}

export class GitError extends Error {
  constructor(message: string, public readonly code = "GIT_ERROR") {
    super(message);
    this.name = "GitError";
  }
}

function runGitBytes(cwd: string, args: string[], input?: string, indexFile?: string): Buffer {
  try {
    return execFileSync("git", [...SAFE_SETTINGS, ...args], {
      cwd,
      encoding: "buffer",
      input: Buffer.from(input ?? ""),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      maxBuffer: MAX_GIT_OUTPUT_BYTES,
      env: { ...gitEnvironment(), ...(indexFile ? { GIT_INDEX_FILE: indexFile } : {}) },
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new GitError("Could not start Git. Install Git and make sure it is on your PATH.", "GIT_NOT_FOUND");
    if ((error as NodeJS.ErrnoException).code === "ENOBUFS") throw new GitError(`Git returned more than ${MAX_GIT_OUTPUT_BYTES / 1024 / 1024} MB for this change. Compare a smaller range of commits.`, "CHANGE_TOO_LARGE");
    const stderr = (error as { stderr?: Buffer }).stderr?.toString("utf8").trim();
    throw new GitError(stderr || (error instanceof Error ? error.message : String(error)));
  }
}

function runGit(cwd: string, args: string[], indexFile?: string): string {
  return runGitBytes(cwd, args, undefined, indexFile).toString("utf8");
}

/**
 * During `git commit -a` or `git commit <path>`, Git gives hooks a temporary index holding what will be committed.
 * It is used only when it lies inside this repository's own Git directory.
 */
function hookIndexFile(cwd: string): string | undefined {
  const requested = process.env.GIT_INDEX_FILE;
  if (!requested) return undefined;
  const indexFile = resolve(requested);
  const fromGitDirectory = relative(resolve(cwd, runGit(cwd, ["rev-parse", "--absolute-git-dir"]).replace(/\r?\n$/, "")), indexFile);
  return fromGitDirectory.startsWith("..") || isAbsolute(fromGitDirectory) ? undefined : indexFile;
}

export function assertGitRepository(cwd: string): void {
  if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new GitError(`Directory not found: ${cwd}.`, "DIRECTORY_NOT_FOUND");
  try {
    if (runGit(cwd, ["rev-parse", "--is-inside-work-tree"]).trim() !== "true") throw new Error("not a work tree");
  } catch (error) {
    if (error instanceof GitError && error.code === "GIT_NOT_FOUND") throw error;
    if (error instanceof Error && error.message.includes("safe.directory")) throw new GitError(`Git does not trust ${cwd} because another user owns it. If you trust it, add it to safe.directory in your user Git configuration.`, "UNTRUSTED_REPOSITORY");
    throw new GitError(`Not a Git repository: ${cwd}. Run this command inside a checkout.`, "NOT_GIT_REPOSITORY");
  }
}

export function resolveCommit(cwd: string, ref: string): string {
  try {
    return runGit(cwd, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]).trim();
  } catch {
    throw new GitError(
      `Could not resolve Git revision "${ref}". Fetch the requested branch or tag and retry; shallow clones may need more history (for example, fetch-depth: 0).`,
      "MISSING_REVISION",
    );
  }
}

export function mergeBase(cwd: string, left: string, right: string): string {
  try {
    return runGit(cwd, ["merge-base", left, right]).trim();
  } catch {
    throw new GitError(
      `Could not find a merge base between ${left} and ${right}. Fetch more history; shallow clones may need fetch-depth: 0.`,
      "MISSING_MERGE_BASE",
    );
  }
}

export function hasCommits(cwd: string): boolean {
  try { return runGit(cwd, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).trim() !== ""; }
  catch { return false; }
}

/** Maps repository paths to blob IDs. Submodules and symbolic links are left out because they hold no source. */
export type Snapshot = Map<string, string>;

function parseEntries(bytes: Buffer, pattern: RegExp): Snapshot {
  const entries: Snapshot = new Map();
  for (const record of bytes.toString("utf8").split("\0")) {
    const match = pattern.exec(record);
    if (match) entries.set(match[2], match[1]);
  }
  return entries;
}

export function commitSnapshot(cwd: string, commit: string): Snapshot {
  return parseEntries(runGitBytes(cwd, ["ls-tree", "-r", "--full-tree", "-z", commit]), /^100\d{3} blob ([0-9a-f]+)\t([\s\S]+)$/);
}

/** Unmerged paths are left out, since a conflicted index has no single version to read. */
export function indexSnapshot(cwd: string): Snapshot {
  return parseEntries(runGitBytes(cwd, ["ls-files", "--stage", "-z", "--", ":(top)"], undefined, hookIndexFile(cwd)), /^100\d{3} ([0-9a-f]+) 0\t([\s\S]+)$/);
}

export interface Blob { text: string; tooLarge: boolean; }

/** Reads many blobs with a few Git processes. Content over the size limit is never loaded. */
export function readBlobs(cwd: string, objectIds: Iterable<string>, maxBytes: number): Map<string, Blob> {
  const result = new Map<string, Blob>();
  const unique = [...new Set(objectIds)];
  if (unique.length === 0) return result;
  let batch: string[] = [];
  let batchBytes = 0;
  const flush = (): void => {
    if (batch.length === 0) return;
    const output = runGitBytes(cwd, ["cat-file", "--batch"], `${batch.join("\n")}\n`);
    let offset = 0;
    while (offset < output.length) {
      const headerEnd = output.indexOf(10, offset);
      const [objectId, type, size] = output.toString("utf8", offset, headerEnd).split(" ");
      if (type !== "blob") { offset = headerEnd + 1; continue; }
      const end = headerEnd + 1 + Number(size);
      result.set(objectId, { text: output.toString("utf8", headerEnd + 1, end), tooLarge: false });
      offset = end + 1;
    }
    batch = [];
    batchBytes = 0;
  };
  for (const [objectId, type, size] of sizesOf(cwd, unique)) {
    if (type !== "blob") continue;
    if (Number(size) > maxBytes) { result.set(objectId, { text: "", tooLarge: true }); continue; }
    if (batchBytes + Number(size) > MAX_BATCH_BYTES) flush();
    batch.push(objectId);
    batchBytes += Number(size) + 128;
  }
  flush();
  return result;
}

function sizesOf(cwd: string, objectIds: string[]): string[][] {
  return runGitBytes(cwd, ["cat-file", "--batch-check"], `${objectIds.join("\n")}\n`).toString("utf8").split("\n").filter(Boolean).map((line) => line.split(" "));
}

/** Decodes the C-style quoting Git applies to unusual paths. */
function unquotePath(value: string): string {
  if (!value.startsWith("\"")) return value;
  const escapes: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, "\"": 34, "\\": 92 };
  const bytes: number[] = [];
  for (const [, octal, escaped, plain] of value.slice(1, value.lastIndexOf("\"")).matchAll(/\\([0-7]{3})|\\(.)|([^\\]+)/g)) {
    if (octal) bytes.push(parseInt(octal, 8));
    else if (escaped) bytes.push(escapes[escaped] ?? escaped.charCodeAt(0));
    else bytes.push(...Buffer.from(plain, "utf8"));
  }
  return Buffer.from(bytes).toString("utf8");
}

/** Reads changed head-side lines per path. Hunk bodies are skipped by length so their content is never parsed as a header. */
export function parsePatch(patch: string): Map<string, ChangedRange[]> {
  const result = new Map<string, ChangedRange[]>();
  let ranges: ChangedRange[] | undefined;
  let removed = 0;
  let added = 0;
  for (const line of patch.split("\n")) {
    if (removed > 0 && line.startsWith("-")) { removed -= 1; continue; }
    if (added > 0 && line.startsWith("+")) { added -= 1; continue; }
    if (line.startsWith("+++ ")) {
      const path = unquotePath(line.slice(4).replace(/\t$/, ""));
      ranges = path === "/dev/null" ? undefined : [];
      if (ranges) result.set(path.replace(/^b\//, ""), ranges);
      continue;
    }
    const match = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!match) continue;
    removed = Number(match[1] ?? 1);
    added = Number(match[3] ?? 1);
    const startLine = Math.max(Number(match[2]), 1);
    ranges?.push({ startLine, endLine: startLine + Math.max(added, 1) - 1 });
  }
  return result;
}

function parseNameStatus(bytes: Buffer): Array<{ status: string; path: string; oldPath?: string }> {
  const fields = bytes.toString("utf8").split("\0").filter(Boolean);
  const result: Array<{ status: string; path: string; oldPath?: string }> = [];
  for (let index = 0; index < fields.length; index += 1) {
    const status = fields[index];
    if (!status) continue;
    if (status.startsWith("R") || status.startsWith("C")) {
      const oldPath = fields[index + 1];
      const path = fields[index + 2];
      if (oldPath && path) result.push({ status: status[0], oldPath, path });
      index += 2;
    } else {
      const path = fields[index + 1];
      if (path) result.push({ status: status[0], path });
      index += 1;
    }
  }
  return result;
}

// Personal Git settings can change how a diff is printed, so every setting the parser relies on is fixed here.
const DIFF_SETTINGS = ["-c", "core.quotePath=false", "-c", "diff.relative=false"];
const PATCH_OPTIONS = ["--no-ext-diff", "--no-textconv", "--no-color", "--src-prefix=a/", "--dst-prefix=b/", "--submodule=short", "--inter-hunk-context=0", "--unified=0"];

function diff(cwd: string, revisions: string[], indexFile?: string): ChangedFile[] {
  const statuses = parseNameStatus(runGitBytes(cwd, [...DIFF_SETTINGS, "diff", "--no-ext-diff", "--name-status", "-z", "--find-renames", ...revisions, "--", ":(top)"], undefined, indexFile));
  const ranges = parsePatch(runGit(cwd, [...DIFF_SETTINGS, "diff", ...PATCH_OPTIONS, "--find-renames", ...revisions, "--", ":(top)"], indexFile));
  return statuses.map((entry) => ({ ...entry, ranges: ranges.get(entry.path) ?? [] }));
}

export function changedFiles(cwd: string, base: string, head: string): ChangedFile[] { return diff(cwd, [base, head]); }

export function stagedFiles(cwd: string): ChangedFile[] { return diff(cwd, ["--cached", "HEAD"], hookIndexFile(cwd)); }
