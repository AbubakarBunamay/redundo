# Local pilot report

Date: 2026-12-13
Project version: `0.1.0`

This report records the `0.1.0` pilot. The synthetic pilot was rerun for `0.2.0` on 2026-12-25 and passed `7/7`. The application pilots have not been repeated, and a later audit found that `0.1.0` could report different functions as exact matches, so its application findings should be read with that in mind.

## Scope

This was an end-to-end local pilot. The pilot creates disposable Git repositories, commits realistic source files, runs the compiled CLI as a separate process, and removes the repositories after each scenario. It does not modify the project repository or require a network service.

Run with:

```bash
npm run pilot
```

## Result

`7/7` pilot tests passed.

| Scenario | Result |
| --- | --- |
| Committed scan across TypeScript, JavaScript, Dart, PHP, C, Rust, Go, and Python | Passed; 13 exact findings, generated files excluded |
| Deterministic JSON and text output | Passed; repeated JSON was byte-for-byte identical |
| Dirty worktree and staged-index scan | Passed; committed scans ignored dirty content and staged scans read the index |
| Paths containing spaces and Git rename tracking | Passed |
| Near matching and helper search | Passed; near matching remained opt-in |
| Configured exclusions and oversized files | Passed; complete reports included reviewable diagnostics |
| Missing revisions, invalid arguments, and outside-Git execution | Passed; exit code `2` and actionable diagnostics |
| Large Git output and deleted supported files | Passed; bounded Git output and deletion-only commits remain complete |
| Repository subdirectory execution | Passed; repository-root pathspecs keep full scans available from nested working directories |

## Defects found and fixed

The pilot found four implementation defects:

1. PHP functions with declared return types were not recognized. The PHP adapter now accepts an optional return type, and the unit test covers it.
2. Git adds a tab separator to unified-diff paths containing spaces. The changed-range parser now removes that separator, so changed functions in paths such as `src/checkout/space copy.ts` are scanned correctly.

3. Repository detection rejected valid nested working directories and Git worktrees. Detection now asks Git whether the location is inside a work tree, and snapshot/diff pathspecs are anchored to the repository root.

4. Inherited Git environment variables could redirect child Git commands away from the requested checkout. Redundo now clears repository-redirection variables while preserving its explicit read-only Git safeguards.

All four fixes were rerun through the existing suite and the pilot.

## Authorized application pilots

Redundo was also run read-only against two separately authorized local application repositories. Project names, local filesystem paths, commit identifiers, and business-specific search terms are intentionally omitted from this public report.

- Application pilot A: committed and staged-index scans completed with exit code `0`, no findings, and no error diagnostics. A helper search returned 20 ranked results.
- Application pilot B: the committed scan completed with exit code `0` and found one exact PHP reuse candidate with no diagnostics. The staged-index scan completed with no findings or diagnostics. A helper search returned 20 ranked results.

The application pilots exposed additional real-world cases now covered by the implementation and regression tests:

1. Git output slightly above Node’s default child-process buffer caused `ENOBUFS`; Git reads now use a bounded 32 MiB buffer.
2. Deleted supported files were incorrectly reported as unreadable head snapshots; deletion-only changes are now ignored as scan targets.

Both application working trees were preserved without modification. The second pilot also demonstrated a coverage improvement: zero-parameter PHP helpers are now recognized, exposing exact reuse candidates that the earlier build skipped.

## Release gates

- `npm run check`: passed
- `npm test`: 17/17 passed
- `npm run pilot`: 7/7 passed
- `npm run pack:check`: passed; 41 package files
- Fresh packed-artifact smoke test: passed; the installed CLI returned exit code `2` with the expected outside-Git guidance
- Source audit: no dynamic code evaluation or shell-string execution found; Git calls use argument arrays and disable external diff/text conversion

## Limitations

This is a local synthetic pilot, not a scan of a production repository. The implementation remains intentionally conservative: it does not claim semantic equivalence, and near matches are advisory only. The default evaluation corpus is still a labeled replay fixture; it is not a claim of production accuracy.
