import { execFileSync } from "node:child_process";
import type { ChangedFile, ChangedRange, Diagnostic, SourceFile } from "./types";

const MAX_GIT_OUTPUT_BYTES = 32 * 1024 * 1024;
const GIT_REDIRECT_VARIABLES = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_CEILING_DIRECTORIES",
] as const;

function gitEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_EXTERNAL_DIFF: "", GIT_CONFIG_NOSYSTEM: "1" };
  for (const variable of GIT_REDIRECT_VARIABLES) delete env[variable];
  return env;
}

export class GitError extends Error {
  constructor(message: string, public readonly code = "GIT_ERROR") {
    super(message);
    this.name = "GitError";
  }
}

function runGit(cwd: string, args: string[], options: { encoding?: BufferEncoding } = {}): string {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: options.encoding ?? "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      maxBuffer: MAX_GIT_OUTPUT_BYTES,
      env: gitEnvironment(),
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new GitError(detail);
  }
}

function runGitBytes(cwd: string, args: string[]): Buffer {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "buffer",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      maxBuffer: MAX_GIT_OUTPUT_BYTES,
      env: gitEnvironment(),
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new GitError(detail);
  }
}

export function assertGitRepository(cwd: string): void {
  try {
    if (runGit(cwd, ["rev-parse", "--is-inside-work-tree"]).trim() !== "true") throw new Error("not a work tree");
  } catch {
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

export function readSnapshot(cwd: string, commit: string, path: string): SourceFile | undefined {
  try {
    const text = runGit(cwd, ["show", `${commit}:${path}`]);
    return { path, text };
  } catch {
    return undefined;
  }
}

export function readIndexSnapshot(cwd: string, path: string): SourceFile | undefined {
  try {
    const text = runGit(cwd, ["show", `:${path}`]);
    return { path, text };
  } catch {
    return undefined;
  }
}

export function listSnapshotPaths(cwd: string, commit: string): string[] {
  const bytes = runGitBytes(cwd, ["ls-tree", "-r", "--name-only", "-z", commit, "--", ":(top)"]);
  return bytes.toString("utf8").split("\0").filter(Boolean);
}

export function listIndexPaths(cwd: string): string[] {
  return runGitBytes(cwd, ["ls-files", "-z", "--", ":(top)"]).toString("utf8").split("\0").filter(Boolean);
}

function parseNum(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseHunkRanges(patch: string, path: string): ChangedRange[] {
  const ranges: ChangedRange[] = [];
  let currentPath: string | undefined;
  for (const line of patch.split("\n")) {
    if (line.startsWith("+++ ")) {
      const candidate = line.slice(4).replace(/\t.*$/, "").replace(/^b\//, "");
      currentPath = candidate === "/dev/null" ? undefined : candidate;
      continue;
    }
    if (currentPath !== path || !line.startsWith("@@")) continue;
    const match = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!match) continue;
    const startLine = parseNum(match[1], 1);
    const count = parseNum(match[2], 1);
    ranges.push({ startLine: Math.max(startLine, 1), endLine: Math.max(startLine + Math.max(count, 1) - 1, startLine) });
  }
  return ranges;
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

export function changedFiles(cwd: string, base: string, head: string): ChangedFile[] {
  const statuses = parseNameStatus(runGitBytes(cwd, ["diff", "--name-status", "-z", "--find-renames", base, head, "--", ":(top)"]));
  const patch = runGit(cwd, ["diff", "--no-ext-diff", "--no-textconv", "--find-renames", "--unified=0", base, head, "--", ":(top)"]);
  return statuses.map((entry) => ({
    ...entry,
    ranges: parseHunkRanges(patch, entry.path),
  }));
}

export function stagedFiles(cwd: string): ChangedFile[] {
  const statuses = parseNameStatus(runGitBytes(cwd, ["diff", "--cached", "--name-status", "-z", "--find-renames", "HEAD", "--", ":(top)"]));
  const patch = runGit(cwd, ["diff", "--cached", "--no-ext-diff", "--no-textconv", "--find-renames", "--unified=0", "HEAD", "--", ":(top)"]);
  return statuses.map((entry) => ({ ...entry, ranges: parseHunkRanges(patch, entry.path) }));
}

export function changedFileMap(files: ChangedFile[]): Map<string, ChangedFile> {
  return new Map(files.map((file) => [file.path, file]));
}

export function gitDiagnostics(error: unknown): Diagnostic {
  if (error instanceof GitError) return { code: error.code, severity: "error", message: error.message };
  return { code: "GIT_ERROR", severity: "error", message: error instanceof Error ? error.message : String(error) };
}
