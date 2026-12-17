<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="assets/logo.svg">
    <img src="assets/logo.svg" alt="Redundo" width="420">
  </picture>
</p>

<p align="center">
  <strong>Find the code you already wrote.</strong><br>
  A read-only Git-aware advisory scanner for spotting reusable helpers before you write them again.
</p>

Redundo is a local, read-only advisory scanner. It compares Git snapshots, identifies changed helpers, and points reviewers to an existing implementation when the evidence supports reuse. It does not execute project code, load project configuration, call a network service, or claim behavioral equivalence.

Status: `0.1.0` technical preview. Findings are advisory and require human review.

## Install from GitHub

Clone the public repository, then build and install the command locally:

```sh
git clone https://github.com/AbubakarBunamay/redundo.git redundo
cd redundo
npm ci
npm run verify
npm run build
npm install -g .
```

Redundo requires Node.js 20 or newer and Git. The command reads the target repository's Git history; it does not install or execute the target project's dependencies.

## Install and build

Requires Node.js 20 or newer.

```sh
npm ci
npm test
npm run build
npm run verify
```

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

Text findings go to stdout. JSON output is schema version 1 and diagnostics stay on stderr. Findings and empty searches exit 0. Invalid arguments, missing revisions, missing merge bases, and unreadable snapshots exit 2.

## Matching model

The exact matcher requires the same language, parameter shape, signature information, and canonical body. It removes trivia and rewrites supported parameter references by binding position while preserving property names, literals, operators, call targets, and control flow. It ignores trivial constant returns, identity functions, and direct one-call wrappers.

The near matcher uses deterministic token overlap with a conservative threshold and requires a matching signature. It reports the score only as a ranking signal. Review imports, types, side effects, error behavior, and requirements before reusing any result.

## Language support

| Language | Files | Supported initial subset |
| --- | --- | --- |
| TypeScript | `.ts`, `.tsx` | Named declarations, named arrow/function expressions, and public methods on exported classes; local-variable normalization |
| JavaScript | `.js`, `.jsx` | Same AST subset through the TypeScript parser, without type claims |
| Dart | `.dart` | Conservative top-level brace functions with simple named parameters |
| PHP | `.php` | Named `function` declarations with simple parameters |
| C | `.c`, `.h` | Conservative brace functions; static functions are not indexed as reusable public helpers |
| Rust | `.rs` | Public `fn` declarations with simple typed parameters and return expressions |
| Go | `.go` | Exported `func` declarations and methods with simple parameters |
| Python | `.py`, `.pyw` | Top-level `def` and `async def` functions with simple parameters |

The adapters intentionally skip ambiguous or malformed constructs. Destructured parameters, re-export chains, macro-dependent C/Rust cases, complex Python indentation or decorators, generated files, and language-specific syntax outside the documented subset produce no guessed finding. Public methods on exported TypeScript/JavaScript classes are supported; framework-specific semantic behavior still requires review.

Generated and vendored paths are skipped by default: `node_modules/`, `vendor/`, `dist/`, `build/`, `coverage/`, `.git/`, and paths containing `.generated.`. A repository may replace these rules and the source-size limit in a committed `.redundo.json`:

```json
{
  "excludedPaths": ["generated/", "vendor/"],
  "maxFileBytes": 524288
}
```

The file is parsed as data from the selected snapshot or staged index; it is never executed.

## JSON v1

Scan reports contain `schemaVersion`, `status`, `baseline`, `head`, `diagnostics`, and `findings`. A finding includes `ruleId`, `matchKind` (`exact` or `near`), `language`, changed and existing source references, and bounded evidence. Search reports contain `schemaVersion`, `status`, `ref`, `query`, `diagnostics`, and ranked `results`.

## GitHub Actions

`.github/workflows/redundo.yml` is an advisory workflow for this repository. It checks out full history, builds the scanner, scans a pull request revision, and uploads one bounded JSON artifact. It requests read-only contents permission and does not execute project build steps or repository configuration. To use Redundo in another repository, check out this repository as a second read-only checkout and invoke `dist/src/cli.js` against the target checkout.

## Evaluation and release status

The deterministic suite uses synthetic Git histories, and `npm run pilot` runs an end-to-end disposable-repository pilot covering committed, staged, dirty, renamed, generated, unsupported, near-match, search, and failure workflows. See [`evaluation/cases.json`](evaluation/cases.json), [`evaluation/pilot-report.md`](evaluation/pilot-report.md), [`evaluation/scorecard.md`](evaluation/scorecard.md), and [`evaluation/README.md`](evaluation/README.md). Production precision, recall, reviewer burden, runtime, and agent-discovery metrics remain unmeasured until labeled production repositories are authorized.

`npm run verify` is the local release gate for type-checking, deterministic tests, the disposable-repository pilot, and package contents. `npm run evaluate` requires an authorized labeled repository via `--repo`; without one it exits `2` with a pending status so an evidence gap cannot be mistaken for a passing evaluation.

The implementation covers the local scanner, staged scans, pre-edit search, opt-in near matches, language adapters, advisory workflow, packaging, evaluation harness documentation, and release artifacts. It does not publish packages or contact external services.
