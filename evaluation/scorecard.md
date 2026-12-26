# Release candidate scorecard

| Measure | Result | Evidence | Status |
| --- | --- | --- | --- |
| Deterministic automated cases | 154 passing tests | `npm test` | Pass |
| Synthetic positive duplicate | Detected with head-side locations | `test/fixtures/positive` | Pass |
| Synthetic negative behavior change | No finding | `test/fixtures/negative` | Pass |
| Staged/index isolation | Tested with unstaged divergence | integration suite | Pass |
| Search ranking | Intended helper ranked first | integration suite | Pass |
| Match kinds | Likely on by default and hidden by `--exact`; near only with `--near` | unit and integration suites | Pass |
| Language routing | TypeScript/JavaScript class methods, Dart, PHP, C, Rust, Go, and Python adapters | language tests and pilot fixtures | Pass |
| Local end-to-end pilot | 7 pilot scenarios passing | `evaluation/pilot-report.md`, `npm run pilot` | Pass |
| Production pilot precision/recall | Not measured | No production repository or labels supplied | Pending |
| Agent discovery | Not measured across fresh sessions | No pilot task supplied | Pending |
| Cross-platform CI | 0.2.1 passed on Linux, macOS, and Windows; 0.3.0 has only run locally on Linux | `.github/workflows/ci.yml` | Pending |
| Repository location portability | Scans from a repository subdirectory; worktree-compatible Git detection | integration suite | Pass |

## 0.3.0 on public projects

Run locally on 2026-12-26. Usefulness was judged by one AI-assisted reading of the results, not by the projects' maintainers, so treat it as a first estimate and not as measured precision. Recall was not measured.

| Project and range | Functions checked | Exact | Likely | Time, 0.2.1 to 0.3.0 |
| --- | --- | --- | --- | --- |
| Excalidraw, 500 commits | 3524 of 4039 | 10 | 5 | 2.7 s to 3.4 s |
| Django, 1000 commits | 3144 of 3425 | 6 | 5 | 3.5 s to 5.0 s |
| Hugo, 500 commits | 2067 of 2216 | 4 | 0 | 2.7 s to 2.4 s |

- All 10 likely matches in these ranges looked worth a review.
- In a sample of 51 likely matches taken evenly from eight whole projects, 41 (80%) looked worth a review. The other 10 were mostly small methods that classes repeat to satisfy the same interface. Copies between separate sample apps counted as worth a review.
- Python reader check: 47,080 functions from Django and the Python 3.14 standard library were compared with Python's own parser. No function boundary was wrong, and every one of the 392 functions in exact-match groups was confirmed as the same code after renaming.

The evaluation command treats an absent labeled repository as pending and exits non-zero. This keeps the release gate honest while leaving production precision/recall as an explicit evidence task.

The pending rows are evidence gaps, not passing results. Publishing or claiming pilot quality requires owner authorization and labeled repositories.
