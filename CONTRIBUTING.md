# Contributing to Redundo

Redundo is intentionally read-only and conservative. Keep language-specific parsing behind `src/languages/`, keep report fields versioned, and never execute repository code or configuration during analysis.

Before opening a change:

```sh
npm ci
npm test
npm run check
npm run pack:check
npm run verify
```

Add a positive and negative fixture for matcher changes. Add an integration case through the CLI for changes that affect Git snapshots, staged content, output, exit status, or packaging. Document unsupported syntax rather than silently guessing.

The first public release remains advisory by default. Do not publish packages, modify external repositories, or add telemetry without owner authorization.
