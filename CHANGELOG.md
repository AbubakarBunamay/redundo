# Changelog

## 0.3.1

### Added

- A helper that exists only in test code is still suggested, now with a note that it has to be moved before reusing it. A match outside the tests is suggested first. Inspired by @mcpdev80's pull request (#8).

### Fixed

- Go functions with unnamed parameters of different types are no longer called exact matches, and `a, b int` now matches `x int, y int`. Thanks to @mcpdev80 for the report and the fix (#9).

## 0.3.0

Catches more duplicates, and says what it did not check.

### Added

- Every scan says how many changed functions it checked, and lists the ones it skipped with a reason.
- Likely matches: the same code with one stated difference, such as `returns string | null instead of string`. They are shown by default, and `--exact` hides them.
- Copies added in the same change are reported as "both new in this change".
- Private helpers are found by `scan` and `find`, with a note about what reuse would take.
- Python class methods, functions in TypeScript and JavaScript class fields, and destructured parameters.
- Exact matches in TypeScript and JavaScript no longer depend on the names used inside callbacks. In Python, they no longer depend on local variable names.

### Changed

- JSON output is now `schemaVersion` 2. It adds `coverage`, `bothNew`, `note`, `access`, and the `likely` match kind.
- Each pair of functions is listed once.
- Files marked as generated, plain member reads, empty constants, and functions that only pass their arguments on are no longer compared.
- Messages about functions the readers could not handle moved from diagnostics to `coverage`.
- Scans of large Python projects take longer, because class methods are now read too.
- The npm homepage points to https://redundo.abubunamay.com.

### Fixed

- Python functions are no longer called exact matches when they differ only in a multi-line decorator, or in f-string text such as `{value=}`, `{{value}}`, format codes, or dictionary keys.
- Methods that depend on classes with the same name in different files are no longer called exact matches.

## 0.2.1

### Fixed

- Python functions that differ only in a string at the very end, such as `+ "!"` and `+ "?"`, are no longer reported as exact matches. Thanks to @mcpdev80 for the report and the fix.
- The README now says that Redundo reads an optional `.redundo.json`.

## 0.2.0

First version prepared for npm.

### Fixed

- Exact matches no longer treat different code as identical. Text after `#` or `//` inside literals, whitespace in literals, Python block depth, return types, default values, `async`, generators, decorators, named arguments, and members of different classes or types now all count.
- Python functions that follow a blank line are found, and Dart, C, and Rust findings point at the correct line.
- Files with non-ASCII names, and repositories with personal Git diff settings such as `diff.mnemonicPrefix` or `color.ui=always`, no longer lose findings.
- Two helpers added in the same change are no longer reported as existing copies of each other.
- Submodules and symbolic links named like source files no longer make a scan incomplete.
- An invalid `.redundo.json` is reported by scans as well as searches.
- Options that do not apply to a command are rejected instead of ignored.
- `scan --staged` in a pre-commit hook reads the right content during `git commit -a` and `git commit <path>`.
- Commands named in a repository's `core.fsmonitor` setting are never run, and partial clones never trigger a download.
- One malformed or deeply nested file no longer stops or stalls a scan, and changes over 32 MB can be scanned.
- Control characters in paths and names are not printed in text output.

### Added

- `--help`, `--version`, and `--option=value`.
- `.mjs`, `.cjs`, `.mts`, and `.cts` files, expression-bodied arrow functions, `export { name }` lists, and CommonJS exports.
- Dart `=>` functions, Python defaults containing brackets, Go receivers and generics, and Rust generics and lifetimes.
- Directory paths such as `src/generated/` in `excludedPaths`.

### Changed

- Large repositories scan much faster, because files are read from Git in batches.
- `find` matches the words inside camelCase and snake_case names.
- Skipped files are reported as one `SKIPPED_PATH` count instead of one diagnostic per file.
- A staged scan before the first commit succeeds with a note.
- Findings are ordered the same way on every machine, regardless of locale.

## 0.1.0

Initial public technical preview.

- Finds changed TypeScript and JavaScript helpers and points reviewers to existing implementations.
- Supports conservative adapters for Dart, PHP, C, Rust, Go, and Python.
- Scans committed Git snapshots and the staged index with deterministic text and JSON reports.
- Provides deterministic pre-edit helper search with opt-in near-match ranking.
- Handles repository subdirectories, worktrees, renames, deletions, spaces in paths, and large diffs.
- Keeps scans read-only and excludes generated files by default.
- Includes unit, integration, pilot, packaging, and release verification coverage.
