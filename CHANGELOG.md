# Changelog

## 0.1.0

Initial public technical preview.

- Finds changed TypeScript and JavaScript helpers and points reviewers to existing implementations.
- Supports conservative adapters for Dart, PHP, C, Rust, Go, and Python.
- Scans committed Git snapshots and the staged index with deterministic text and JSON reports.
- Provides deterministic pre-edit helper search with opt-in near-match ranking.
- Handles repository subdirectories, worktrees, renames, deletions, spaces in paths, and large diffs.
- Keeps scans read-only and excludes generated files by default.
- Includes unit, integration, pilot, packaging, and release verification coverage.
