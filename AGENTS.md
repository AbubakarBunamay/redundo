# Redundo agent guidance

Before creating a reusable helper, run:

```sh
redundo find "<plain-language description>"
```

Review the top results in context. If the intended helper is already present, reuse it only after checking its types, imports, side effects, error behavior, and requirements.

Before handing off a change, run:

```sh
redundo scan --base origin/main --format json
```

For partially staged work, use `redundo scan --staged`; do not assume unstaged edits are part of that report. Findings are advisory. A clean exit means the scan completed, not that every helper is unique.
