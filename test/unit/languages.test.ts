import assert from "node:assert/strict";
import test from "node:test";
import { extractSource } from "../../src/languages";
import { findMatches } from "../../src/matcher";

test("routes Dart, PHP, and C through conservative adapters", () => {
  const javascript = extractSource("lib/email.js", "export const normalizeEmail = (value) => { return value.trim().toLowerCase(); };");
  const jsx = extractSource("lib/email.jsx", "export const normalizeEmail = (value) => { return <span>{value}</span>; };");
  const dart = extractSource("lib/email.dart", "String normalizeEmail(String value) { return value.trim().toLowerCase(); }");
  const php = extractSource("lib/email.php", "function normalizeEmail(string $value): string { return trim(strtolower($value)); }");
  const c = extractSource("lib/email.c", "char *normalize_email(const char *value) { return trim(value); }");
  assert.equal(javascript.functions[0].language, "javascript");
  assert.equal(jsx.functions[0].language, "javascript");
  assert.equal(dart.functions[0].language, "dart");
  assert.equal(php.functions[0].language, "php");
  assert.equal(c.functions[0].language, "c");
  assert.equal(dart.functions[0].exported, true);
});

test("routes Rust, Go, and Python through reusable function adapters", () => {
  const rust = extractSource("src/email.rs", "pub fn normalize_email(value: &str) -> String { value.trim().to_lowercase() }");
  const go = extractSource("email.go", "package email\nfunc NormalizeEmail(value string) string { return strings.ToLower(strings.TrimSpace(value)) }");
  const python = extractSource("email.py", "def normalize_email(value: str) -> str:\n    return value.strip().lower()\n");
  assert.equal(rust.functions[0].language, "rust");
  assert.equal(rust.functions[0].exported, true);
  assert.equal(go.functions[0].language, "go");
  assert.equal(go.functions[0].exported, true);
  assert.equal(python.functions[0].language, "python");
  assert.equal(python.functions[0].exported, true);
});

test("keeps zero-parameter public functions eligible for exact matching", () => {
  const left = extractSource("left.php", "function databaseIsReachable(): bool { return DB::connection()->getPdo()->getAttribute(PDO::ATTR_CONNECTION_STATUS); }");
  const right = extractSource("right.php", "function canReachDatabase(): bool { return DB::connection()->getPdo()->getAttribute(PDO::ATTR_CONNECTION_STATUS); }");
  assert.equal(left.functions.length, 1);
  assert.equal(right.functions.length, 1);
  assert.equal(findMatches(left.functions[0], right.functions)?.matchKind, "exact");
});

test("near matches are opt-in and never cross language boundaries", () => {
  const target = extractSource("new.dart", "String cleanEmail(String input) { return input.trim().toLowerCase().replace(\" \", \"\"); }").functions[0];
  const existing = extractSource("old.dart", "String normalizeEmail(String value) { return value.trim().toLowerCase(); }").functions[0];
  assert.equal(findMatches(target, [existing]), undefined);
  const near = findMatches(target, [existing], { near: true });
  assert.equal(near?.matchKind, "near");
  const php = extractSource("old.php", "function normalizeEmail($value) { return trim(strtolower($value)); }").functions[0];
  assert.equal(findMatches(target, [php], { near: true }), undefined);
});
