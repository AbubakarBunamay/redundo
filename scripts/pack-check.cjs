const { spawnSync } = require("node:child_process");

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const result = spawnSync(npm, ["pack", "--dry-run", "--json", "--loglevel=error"], {
  encoding: "utf8",
  shell: process.platform === "win32",
  stdio: ["ignore", "pipe", "pipe"],
});

if (result.error) throw result.error;
if (result.status !== 0) {
  process.stderr.write(result.stderr || result.stdout);
  process.exit(result.status ?? 1);
}

const reportStart = result.stdout.indexOf("[");
if (reportStart < 0) throw new Error("npm pack did not return a JSON report.");

const report = JSON.parse(result.stdout.slice(reportStart));
const files = new Set(report[0]?.files?.map((entry) => entry.path) ?? []);
const required = ["README.md", "LICENSE", "package.json", "dist/src/cli.js", "assets/logo.svg", "assets/logo-dark.svg"];
const missing = required.filter((path) => !files.has(path));
if (missing.length > 0) throw new Error(`Package is missing: ${missing.join(", ")}`);

const unexpected = [...files].filter((path) => /^(?:src|test|evaluation|dist\/test|dist\/src\/evaluation)\/|\.map$/.test(path));
if (unexpected.length > 0) throw new Error(`Package contains development files: ${unexpected.join(", ")}`);

process.stdout.write(`package check: ${files.size} files, ${report[0].filename}\n`);
