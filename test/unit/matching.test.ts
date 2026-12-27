import assert from "node:assert/strict";
import test from "node:test";
import { extractSource } from "../../src/languages";
import { findMatches } from "../../src/matcher";
import type { Finding, FunctionCandidate } from "../../src/types";

function read(path: string, source: string): FunctionCandidate[] { return extractSource(path, source).functions; }

function likely(targetPath: string, target: string, existingPath: string, existing: string): Finding | undefined {
  return findMatches(read(targetPath, target)[0], read(existingPath, existing), { likely: true });
}

const METHOD = "        rows = [r.id for r in self.load(v) if r.ok]\n        self.save(rows)\n        return len(rows) + self.base\n";

test("a likely match names the one difference", () => {
  for (const [extension, target, existing, difference] of [
    ["ts", "export function a(v: string): string | null { return v.trim().big(); }", "export function b(v: string): string { return v.trim().big(); }", "returns string | null instead of string"],
    ["ts", "export function a(v: Email) { return v.trim().big(); }", "export function b(v: string) { return v.trim().big(); }", "takes (Email) instead of (string)"],
    ["ts", "export function a(v: string): string { return v.trim().big(); }", "export function b(v: string) { return v.trim().big(); }", "declares that it returns string; the existing one declares nothing"],
    ["py", "def a(v) -> str:\n    return v.strip().lower()\n", "def b(v):\n    return v.strip().lower()\n", "declares that it returns str; the existing one declares nothing"],
    ["py", `class A:\n    def a(self, v):\n${METHOD}`, `class B:\n    def b(self, v):\n${METHOD}`, "depends on A instead of B"],
    ["py", `class A:\n    def a(self, v):\n${METHOD}`, `class A:\n    def b(self, v):\n${METHOD}`, "depends on a different A, declared elsewhere"],
  ]) {
    const finding = likely(`new.${extension}`, target, `old.${extension}`, existing);
    assert.equal(finding?.matchKind, "likely", difference);
    assert.deepEqual(finding?.evidence.differences, [difference]);
    assert.equal(finding?.evidence.score, undefined);
  }
});

test("a likely match is never a changed value, default, or kind of function", () => {
  for (const [extension, target, existing] of [
    ["ts", "export function a(v: string): string { return v.split('-').pop(); }", "export function b(v: string) { return v.split('_').pop(); }"],
    ["ts", "export function a(v = 1): number { return v * 2 + 1; }", "export function b(v = 9) { return v * 2 + 1; }"],
    ["ts", "export async function a(v: string) { return v.trim().big(); }", "export function b(v: string) { return v.trim().big(); }"],
    ["ts", "export function a(...v: string[]) { return v.join('').trim(); }", "export function b(v: string) { return v.join('').trim(); }"],
    ["py", "@cache\ndef a(v):\n    return v.strip().lower()\n", "def b(v) -> str:\n    return v.strip().lower()\n"],
    ["php", "<?php function a(int $v = 1) { return $v * 2 + 1; }", "<?php function b(string $v = 9) { return $v * 2 + 1; }"],
  ]) assert.equal(likely(`new.${extension}`, target, `old.${extension}`, existing), undefined, target);
});

test("short stubs, short methods, and ordinary test methods are not likely matches", () => {
  assert.equal(likely("new.c", "int a(T *v) { UNUSED(v); return 0; }", "old.c", "int b(U *v) { UNUSED(v); return 0; }"), undefined);
  assert.equal(likely("new.py", "class A:\n    def a(self, v):\n        return self.n + v * 2\n", "old.py", "class B:\n    def b(self, v):\n        return self.n + v * 2\n"), undefined);
  assert.equal(likely("tests/test_new.py", `class A:\n    def a(self, v):\n${METHOD}`, "tests/test_old.py", `class B:\n    def b(self, v):\n${METHOD}`), undefined);
});

test("likely matches stay off unless they are asked for", () => {
  const [target] = read("new.ts", "export function a(v: string): string { return v.trim().big(); }");
  assert.equal(findMatches(target, read("old.ts", "export function b(v: string) { return v.trim().big(); }")), undefined);
});

test("private helpers match in every language, with a note about reuse", () => {
  for (const [extension, target, existing, note] of [
    ["ts", "export function a(v: string) { return v.trim().big(); }", "function b(v: string) { return v.trim().big(); }", /private to its file/],
    ["ts", "export function a(v: string) { return v.trim().big(); }", "export class B { private b(v: string) { return v.trim().big(); } }", /private to its class/],
    ["py", "def a(v):\n    return v.strip().lower()\n", "def _b(v):\n    return v.strip().lower()\n", /name marks it as private/],
    ["go", "func a(v int) int { return v*2 + 1 }", "func b(v int) int { return v*2 + 1 }", /private to its package/],
    ["rs", "pub fn a(v: i32) -> i32 { v * 2 + 1 }", "fn b(v: i32) -> i32 { v * 2 + 1 }", /private to its file/],
    ["dart", "int a(int v) { return v * 2 + 1; }", "int _b(int v) { return v * 2 + 1; }", /private to its file/],
    ["php", "<?php function a($v) { return $v * 2 + 1; }", "<?php class B { private function b($v) { return $v * 2 + 1; } }", /private to its class/],
    ["c", "int a(int v) { return v * 2 + 1; }", "static int b(int v) { return v * 2 + 1; }", /private to its file/],
  ] as Array<[string, string, string, RegExp]>) {
    const finding = findMatches(read(`one/new.${extension}`, target)[0], read(`two/old.${extension}`, existing));
    assert.equal(finding?.matchKind, "exact", extension);
    assert.match(finding?.note ?? "", note, extension);
  }
});

test("a helper that can already be called needs no note", () => {
  const goHelper = "func b(v int) int { return v*2 + 1 }";
  assert.equal(findMatches(read("pkg/new.go", "func a(v int) int { return v*2 + 1 }")[0], read("pkg/old.go", goHelper))?.note, undefined);
  const file = read("a.ts", "function b(v: string) { return v.trim().big(); }\nexport function a(v: string) { return v.trim().big(); }");
  const finding = findMatches(file[1], file);
  assert.equal(finding?.existing.name, "b");
  assert.equal(finding?.note, undefined);
});

test("a public helper is suggested before a private one", () => {
  const helpers = [...read("a.ts", "function b(v: string) { return v.trim().big(); }"), ...read("z.ts", "export function c(v: string) { return v.trim().big(); }")];
  assert.equal(findMatches(read("new.ts", "export function a(v: string) { return v.trim().big(); }")[0], helpers)?.existing.name, "c");
});

test("helpers inside other functions are not suggested", () => {
  const nested = read("old.ts", "export function outer(x: string) { const inner = (v: string) => v.trim().big(); return inner(x) + x; }");
  assert.equal(nested.find((fn) => fn.name === "inner")?.nested, true);
  assert.equal(findMatches(read("new.ts", "export const a = (v: string) => v.trim().big();")[0], nested), undefined);
});

test("reads Python methods, including nested classes and conditional definitions", () => {
  const result = extractSource("a.py", "class A:\n    x = 1\n\n    def one(self):\n        return self.x + 1\n\n    class B:\n        def two(self):\n            def inner():\n                return 1\n            return inner() + 1\n\n    def __init__(self):\n        pass\n\nif x:\n    def three(v):\n        return v + 1\n");
  assert.deepEqual(result.functions.map((fn) => [fn.name, fn.container, fn.startLine, fn.endLine]), [["one", "A", 4, 5], ["two", "A.B", 8, 11], ["three", "", 17, 18]]);
  assert.deepEqual(result.skipped.map((fn) => [fn.name, fn.reason]), [["__init__", "special method"]]);
});

test("explains the functions it does not compare", () => {
  const skipped = (path: string, source: string): string[][] => extractSource(path, source).skipped.map((fn) => [fn.name, fn.reason]);
  assert.deepEqual(skipped("a.ts", "export class A { constructor() { go(); } get x() { return f(1) + 1; } ['k'](v) { return v; } }\nexport const api = { get: (v) => v + 1 };\nexport const Box = memo((v) => v + 1);\nexport default function () { return 1; }"), [
    ["constructor", "constructor"], ["x", "getter or setter"], ["[computed]", "computed name"], ["get", "function stored in an object"], ["Box", "function passed through another call"], ["default", "function without a name"],
  ]);
  assert.deepEqual(skipped("a.c", "int main(void) { return run(1) + 1; }\nint a(int v[]) { return v[0] + 1; }"), [["main", "program entry point"], ["a", "unsupported parameters"]]);
});

test("a helper that only exists in test code is still shown, with a note", () => {
  const go = (name: string): string => `func ${name}(v int) int { return v*2 + 1 }`;
  assert.match(findMatches(read("pkg/new.go", go("a"))[0], read("pkg/old_test.go", go("b")))?.note ?? "", /only in test code/);
  assert.equal(findMatches(read("pkg/new_test.go", go("a"))[0], read("pkg/old_test.go", go("b")))?.note, undefined);
  assert.equal(findMatches(read("pkg/new.go", go("a"))[0], [...read("pkg/a_test.go", go("B")), ...read("pkg/z.go", go("c"))])?.existing.name, "c");
});
