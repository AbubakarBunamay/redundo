<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/AbubakarBunamay/redundo/main/assets/logo-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/AbubakarBunamay/redundo/main/assets/logo.svg">
    <img src="https://raw.githubusercontent.com/AbubakarBunamay/redundo/main/assets/logo.svg" alt="Redundo" width="420">
  </picture>
</p>

<p align="center">
  <strong>Find the code you already wrote.</strong><br>
  A read-only Git-aware advisory scanner for spotting reusable helpers before you write them again.
</p>

Redundo is a local, read-only advisory scanner. It compares Git snapshots, identifies changed helpers, and points reviewers to an existing implementation when the evidence supports reuse. It does not execute project code, call a network service, or claim behavioral equivalence. The only project setting it reads is an optional `.redundo.json`, which it parses as data.

Status: `0.2.1` technical preview. Findings are advisory and require human review.

## Example

A branch adds `cleanCustomerEmail`, but the project already has the same helper under another name:

```text
$ redundo scan --base main
Redundo: 1 possible reuse suggestion

src/checkout/customer.ts:1  cleanCustomerEmail
  Possible reuse: src/users/email.ts:1  normalizeEmail
  Evidence: Same canonical function body after supported parameter renaming; review types, imports, side effects, and requirements before reusing.
```

## Install

Redundo requires Node.js 20 or newer and Git.

```sh
npm install -g redundo
```

Or run it once without installing:

```sh
npx redundo scan --base origin/main
```

It reads the target repository's Git history and never installs or runs the target project's dependencies.

After installation, run Redundo from the target repository:

```sh
cd /path/to/your/project
redundo scan --base origin/main
redundo scan --staged
redundo find "normalize customer email"
```

## Commands

Scan committed changes:

```sh
redundo scan --base origin/main
redundo scan --base main --head feature/checkout
redundo scan --base origin/main --format json
```

Scan only the staged index, keeping unstaged edits out of the result:

```sh
redundo scan --staged
```

To check every commit, run it from `.git/hooks/pre-commit`. Findings are printed but never block the commit:

```sh
#!/bin/sh
redundo scan --staged || true
```

Search existing helpers before adding one:

```sh
redundo find "format fuel cost"
redundo find "normalize email" --ref HEAD --format json
redundo find "parse route" --staged
```

Opt into near-match ranking when exact matching is not enough:

```sh
redundo scan --base origin/main --near
```

Near matches are explicitly labeled as syntax-ranking signals, never probabilities or equivalence claims.

Run `redundo --help` for every option. Text findings go to stdout. JSON output is schema version 1 and diagnostics stay on stderr. Findings and empty searches exit 0. Invalid arguments, missing revisions, missing merge bases, and unreadable snapshots exit 2.

## Matching model

The exact matcher requires the same language, parameter shape, signature information, and canonical body. Signature information covers parameter types and defaults, declared return types, `async`, generators, and decorators. The matcher removes comments and formatting and rewrites supported parameter references by position, while preserving property names, literals, operators, call targets, and control flow. It ignores empty functions, constant returns, identity functions, and direct one-call wrappers. A helper counts as existing only when the baseline already had it.

The near matcher uses deterministic token overlap with a conservative threshold and requires a matching signature. It reports the score only as a ranking signal. Review imports, types, side effects, error behavior, and requirements before reusing any result.

## Language support

| Language | Files | Supported initial subset |
| --- | --- | --- |
| TypeScript | `.ts`, `.tsx`, `.mts`, `.cts` | Named declarations, arrow and function expressions, and public methods on exported classes; local-variable normalization |
| JavaScript | `.js`, `.jsx`, `.mjs`, `.cjs` | Same subset through the TypeScript parser, plus CommonJS exports, without type claims |
| Dart | `.dart` | Functions and methods with brace or `=>` bodies and simple named parameters |
| PHP | `.php` | Named functions and non-private methods with simple parameters |
| C | `.c`, `.h` | Brace functions; static functions are not indexed as reusable, and bodies with preprocessor directives are skipped |
| Rust | `.rs` | Public `fn` declarations with simple typed parameters, generics, and lifetimes |
| Go | `.go` | Exported functions and methods with simple parameters; opt-in package-local helpers |
| Python | `.py`, `.pyw` | Top-level `def` and `async def` functions; class methods are not indexed |

The adapters intentionally skip ambiguous or malformed constructs. Destructured parameters, re-export chains, macro-dependent C/Rust cases, multi-line Python decorators, generated files, and language-specific syntax outside the documented subset produce no guessed finding. Public methods on exported TypeScript/JavaScript classes are supported; framework-specific semantic behavior still requires review.

Generated and vendored paths are skipped by default: `node_modules/`, `vendor/`, `dist/`, `build/`, `coverage/`, `.git/`, and paths containing `.generated.`. A repository may replace these rules and the source-size limit in a committed `.redundo.json`:

```json
{
  "excludedPaths": ["generated/", "vendor/"],
  "maxFileBytes": 524288,
  "includePrivateGoHelpers": true
}
```

`includePrivateGoHelpers` defaults to `false`. When enabled, scans can suggest unexported Go helpers only in the same directory and declared package, and never suggest a test-only helper for production code. The `find` command labels package-local and test-only results so callers can check accessibility. Go build constraints, platform-specific files, imports and semantic equivalence are not resolved; all results remain advisory. Special non-reusable names (`init`, `main`, and `_`) are excluded from the opt-in index.

A pattern ending in `/` matches a directory name or path at any depth, and any other pattern matches as text. The file is parsed as data from the selected snapshot or staged index; it is never executed.

## JSON v1

Scan reports contain `schemaVersion`, `status`, `baseline`, `head`, `diagnostics`, and `findings`. A finding includes `ruleId`, `matchKind` (`exact` or `near`), `language`, changed and existing source references, and bounded evidence. Search reports contain `schemaVersion`, `status`, `ref`, `query`, `diagnostics`, and ranked `results`.

## GitHub Actions

`.github/workflows/redundo.yml` is an advisory workflow for this repository. It checks out full history, builds the scanner, scans a pull request revision, and uploads one bounded JSON artifact. It requests read-only contents permission and does not execute project build steps or repository configuration.

To use Redundo in another repository, check out the full history (`fetch-depth: 0`) and add this step to a `pull_request` workflow:

```yaml
- name: Look for reusable helpers
  env:
    BASE: ${{ github.event.pull_request.base.sha }}
  run: npx --yes redundo@0.2.1 scan --base "$BASE"
```

## Evaluation and release status

The deterministic suite uses synthetic Git histories, and `npm run pilot` runs an end-to-end disposable-repository pilot covering committed, staged, dirty, renamed, generated, unsupported, near-match, search, and failure workflows. See [`evaluation/cases.json`](evaluation/cases.json), [`evaluation/pilot-report.md`](evaluation/pilot-report.md), [`evaluation/scorecard.md`](evaluation/scorecard.md), and [`evaluation/README.md`](evaluation/README.md). Production precision, recall, reviewer burden, runtime, and agent-discovery metrics remain unmeasured until labeled production repositories are authorized.

`npm run verify` is the local release gate for type-checking, deterministic tests, the disposable-repository pilot, and package contents. `npm run evaluate` requires an authorized labeled repository via `--repo`; without one it exits `2` with a pending status so an evidence gap cannot be mistaken for a passing evaluation.

The implementation covers the local scanner, staged scans, pre-edit search, opt-in near matches, language adapters, advisory workflow, packaging, evaluation harness documentation, and release artifacts. It does not publish packages or contact external services.
