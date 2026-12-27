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

Status: `0.3.1` technical preview. Findings are advisory and require human review.

## Example

A branch adds `cleanCustomerEmail`, but the project already has the same helper under another name:

```text
$ redundo scan --base main
Redundo: 1 possible reuse suggestion (1 changed function checked against 1 existing helper)

src/checkout/customer.ts:1  cleanCustomerEmail
  Possible reuse: src/users/email.ts:1  normalizeEmail
  Evidence: Same canonical function body after supported renaming; review types, imports, side effects, and requirements before reusing.
```

When some code could not be compared, the report says so, so an empty result is never mistaken for proof:

```text
Redundo: no duplicates found in the 1 changed function checked against 2 existing helpers, between 1a73c773187a and 2c4a29bd9332.

Skipped 2 of 3 changed functions:
  src/form.ts:2  constructor  constructor
  src/form.ts:3  size  too small to compare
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

A scan reports exact matches, and likely ones that have the same body and one stated difference. Narrow or widen that:

```sh
redundo scan --base origin/main --exact   # exact matches only
redundo scan --base origin/main --near    # also similar code, which needs more review
```

Near matches are explicitly labeled as syntax-ranking signals, never probabilities or equivalence claims.

Run `redundo --help` for every option. Text findings go to stdout. JSON output is schema version 2 and diagnostics stay on stderr. Findings and empty searches exit 0. Invalid arguments, missing revisions, missing merge bases, and unreadable snapshots exit 2.

## Matching model

Redundo reports three kinds of match, and always says which one it is:

| Kind | Shown | Meaning |
| --- | --- | --- |
| Exact | Always | Same language, signature, and canonical body |
| Likely | Unless `--exact` is used | Same canonical body with one kind of difference, which is stated: types, or the class the code depends on |
| Near | Only with `--near` | Similar tokens and the same signature |

The matcher removes comments and formatting and rewrites the names of parameters. In TypeScript, JavaScript, and Python it also rewrites local variables, and in TypeScript and JavaScript the names inside callbacks. It keeps property names, literals, operators, call targets, and control flow. Default values, `async`, generators, and decorators must be equal even for a likely match.

A helper counts as existing only when the baseline already had it. Copies added in the same change are reported as "both new in this change". Private helpers, and helpers that exist only in test code, are included with a note about what reuse would take.

Constants, plain member reads, and functions that only pass their arguments to one other call are too small to compare. Short methods and ordinary test methods are left out of likely matches, because classes often repeat them on purpose.

Review imports, types, side effects, error behavior, and requirements before reusing any result. Two files can use the same name for different things.

## Language support

| Language | Files | Supported initial subset |
| --- | --- | --- |
| TypeScript | `.ts`, `.tsx`, `.mts`, `.cts` | Named declarations, arrow and function expressions, class methods, and functions in class fields, including destructured parameters |
| JavaScript | `.js`, `.jsx`, `.mjs`, `.cjs` | Same subset through the TypeScript parser, plus CommonJS exports, without type claims |
| Dart | `.dart` | Functions and methods with brace or `=>` bodies and simple named parameters |
| PHP | `.php` | Named functions and methods with simple parameters |
| C | `.c`, `.h` | Brace functions; bodies with preprocessor directives are skipped |
| Rust | `.rs` | `fn` declarations with simple typed parameters, generics, and lifetimes |
| Go | `.go` | Functions and methods with named, grouped, or unnamed parameters |
| Python | `.py`, `.pyw` | `def` and `async def` functions and class methods, except special methods such as `__init__` |

The adapters skip ambiguous or malformed constructs instead of guessing, such as macro-dependent C and Rust, re-export chains, constructors, getters, and functions stored in objects. Skipped functions that your change touches are listed in the report when the adapter can recognize them. Functions inside other functions are compared, but never suggested for reuse.

Files that say they are generated in their first lines are skipped. Generated and vendored paths are skipped by default: `node_modules/`, `vendor/`, `dist/`, `build/`, `coverage/`, `.git/`, and paths containing `.generated.`. A repository may replace these rules and the source-size limit in a committed `.redundo.json`:

```json
{
  "excludedPaths": ["generated/", "vendor/"],
  "maxFileBytes": 524288
}
```

A pattern ending in `/` matches a directory name or path at any depth, and any other pattern matches as text. The file is parsed as data from the selected snapshot or staged index; it is never executed.

## JSON v2

Scan reports contain `schemaVersion`, `status`, `baseline`, `head`, `diagnostics`, `coverage`, and `findings`. `coverage` holds `changedFunctions`, `checkedFunctions`, `existingHelpers`, `skippedFunctions` with a reason for each, and `unreadFiles`. A finding includes `ruleId`, `matchKind` (`exact`, `likely`, or `near`), `language`, changed and existing source references, `bothNew`, an optional `note` about reuse, and bounded evidence, where `differences` explains a likely match. Search reports contain `schemaVersion`, `status`, `ref`, `query`, `diagnostics`, and ranked `results`, each with an `access` value such as `public` or `file`. Version 2 added `coverage`, `bothNew`, `note`, `access`, and likely matches.

## GitHub Actions

`.github/workflows/redundo.yml` is an advisory workflow for this repository. It checks out full history, builds the scanner, scans a pull request revision, and uploads one bounded JSON artifact. It requests read-only contents permission and does not execute project build steps or repository configuration.

To use Redundo in another repository, check out the full history (`fetch-depth: 0`) and add this step to a `pull_request` workflow:

```yaml
- name: Look for reusable helpers
  env:
    BASE: ${{ github.event.pull_request.base.sha }}
  run: npx --yes redundo@0.3.1 scan --base "$BASE"
```

## Evaluation and release status

The deterministic suite uses synthetic Git histories, and `npm run pilot` runs an end-to-end disposable-repository pilot covering committed, staged, dirty, renamed, generated, unsupported, near-match, search, and failure workflows. See [`evaluation/cases.json`](evaluation/cases.json), [`evaluation/pilot-report.md`](evaluation/pilot-report.md), [`evaluation/scorecard.md`](evaluation/scorecard.md), and [`evaluation/README.md`](evaluation/README.md). Production precision, recall, reviewer burden, runtime, and agent-discovery metrics remain unmeasured until labeled production repositories are authorized.

`npm run verify` is the local release gate for type-checking, deterministic tests, the disposable-repository pilot, and package contents. `npm run evaluate` requires an authorized labeled repository via `--repo`; without one it exits `2` with a pending status so an evidence gap cannot be mistaken for a passing evaluation.

The implementation covers the local scanner, staged scans, pre-edit search, likely and opt-in near matches, language adapters, advisory workflow, packaging, evaluation harness documentation, and release artifacts. It does not publish packages or contact external services.
