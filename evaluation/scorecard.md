# Release candidate scorecard

| Measure | Result | Evidence | Status |
| --- | --- | --- | --- |
| Deterministic automated cases | 95 passing tests | `npm test` | Pass |
| Synthetic positive duplicate | Detected with head-side locations | `test/fixtures/positive` | Pass |
| Synthetic negative behavior change | No finding | `test/fixtures/negative` | Pass |
| Staged/index isolation | Tested with unstaged divergence | integration suite | Pass |
| Search ranking | Intended helper ranked first | integration suite | Pass |
| Near match opt-in | Exact off, labeled near on | integration suite | Pass |
| Language routing | TypeScript/JavaScript class methods, Dart, PHP, C, Rust, Go, and Python adapters | language tests and pilot fixtures | Pass |
| Local end-to-end pilot | 7 pilot scenarios passing | `evaluation/pilot-report.md`, `npm run pilot` | Pass |
| Production pilot precision/recall | Not measured | No production repository or labels supplied | Pending |
| Agent discovery | Not measured across fresh sessions | No pilot task supplied | Pending |
| Cross-platform CI | The 0.2.1 Python fix passed on Linux, macOS, and Windows with Node.js 20, 22, and 24 | `.github/workflows/ci.yml` | Pass |
| Repository location portability | Scans from a repository subdirectory; worktree-compatible Git detection | integration suite | Pass |

The evaluation command treats an absent labeled repository as pending and exits non-zero. This keeps the release gate honest while leaving production precision/recall as an explicit evidence task.

The pending rows are evidence gaps, not passing results. Publishing or claiming pilot quality requires owner authorization and labeled repositories.
