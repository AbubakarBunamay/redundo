const { readdirSync, statSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { spawnSync } = require("node:child_process");

function testFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return testFiles(path);
    return entry.isFile() && entry.name.endsWith(".test.js") ? [path] : [];
  });
}

const directories = process.argv.slice(2).map((path) => resolve(path));
const files = directories.flatMap((directory) => {
  if (!statSync(directory).isDirectory()) throw new Error(`Test directory not found: ${directory}`);
  return testFiles(directory);
});

if (files.length === 0) throw new Error("No compiled test files found.");

const result = spawnSync(process.execPath, ["--test", "--test-reporter=dot", ...files], {
  stdio: "inherit",
});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
