import assert from "node:assert/strict";
import test from "node:test";
import { extractTypeScript } from "../../src/languages/typescript";
import { findExactMatches } from "../../src/matcher";

test("normalizes comments and parameter names for declarations and arrows", () => {
  const left = extractTypeScript("left.ts", `export function normalizeEmail(value: string) { return value.trim().toLowerCase(); }`);
  const right = extractTypeScript("right.ts", `export const cleanEmail = (input: string) => { /* same */ return input.trim().toLowerCase(); };`);
  assert.equal(left.functions.length, 1);
  assert.equal(right.functions.length, 1);
  assert.equal(left.functions[0].fingerprint, right.functions[0].fingerprint);
});

test("does not rewrite property names that resemble parameters", () => {
  const result = extractTypeScript("property.ts", `export function pick(user: { user: string }) { return user.user; }`);
  assert.equal(result.functions.length, 1);
  assert.match(result.functions[0].fingerprint, /^[a-f0-9]{64}$/);
});

test("skips shadowed parameters and trivial functions", () => {
  const result = extractTypeScript("skip.ts", `
    export function identity(value: string) { return value; }
    export function shadow(value: string) { return (() => { const value = "x"; return value; })(); }
  `);
  assert.equal(result.functions.length, 1);
  assert.equal(result.functions[0].name, "identity");
  assert.equal(result.functions[0].trivial, true);
});

test("does not match different literals or signatures", () => {
  const left = extractTypeScript("left.ts", `export function one(value: string) { return value.trim().toLowerCase(); }`);
  const right = extractTypeScript("right.ts", `export function two(value: number) { return value.trim().toLowerCase(); }`);
  assert.notEqual(left.functions[0].fingerprint, right.functions[0].fingerprint);
  assert.equal(findExactMatches(left.functions[0], right.functions), undefined);
});

test("extracts public class methods and normalizes local variable names", () => {
  const left = extractTypeScript("left.ts", `export class EmailTools {\n  normalize(value: string) {\n    const cleaned = value.trim();\n    return cleaned.toLowerCase();\n  }\n  private hidden(value: string) { return value.trim(); }\n}`);
  const right = extractTypeScript("right.ts", `export class EmailTools {\n  clean(input: string) {\n    const result = input.trim();\n    return result.toLowerCase();\n  }\n}`);
  const leftPublic = left.functions.filter((candidate) => candidate.exported);
  const rightPublic = right.functions.filter((candidate) => candidate.exported);
  assert.equal(leftPublic.length, 1);
  assert.equal(rightPublic.length, 1);
  assert.equal(leftPublic[0].name, "normalize");
  assert.equal(leftPublic[0].fingerprint, rightPublic[0].fingerprint);
});
