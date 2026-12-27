import assert from "node:assert/strict";
import test from "node:test";
import { extractSource } from "../../src/languages";
import { findMatches } from "../../src/matcher";

function matchKind(extension: string, target: string, existing: string): string | undefined {
  const left = extractSource(`new.${extension}`, target).functions;
  const right = extractSource(`old.${extension}`, existing).functions;
  assert.ok(left.length > 0 && right.length > 0, "both sources must contain a supported function");
  return findMatches(left[0], right)?.matchKind;
}

const DIFFERENT: Array<[string, string, string, string]> = [
  ["Python trailing string literal in an indented body", "py", "def a(v):\n    v = v.strip()\n    return v.lower() + '!'\n", "def b(w):\n    w = w.strip()\n    return w.lower() + '?'\n"],
  ["Python trailing string literal in an inline body", "py", "def a(v): return v.strip() + '!'", "def b(w): return w.strip() + '?'"],
  ["Python trailing string literal before a comment", "py", "def a(v):\n    return v.strip() + '!' # note\n", "def b(w):\n    return w.strip() + '?' # note\n"],
  ["Python trailing triple-quoted string", "py", "def a(v):\n    return v.strip() + \"\"\"!\nhello\"\"\"\n", "def b(w):\n    return w.strip() + \"\"\"?\nhello\"\"\"\n"],
  ["Python text after # in a literal", "py", "def a(v):\n    return v.replace('#a', 'x')\n", "def b(v):\n    return v.replace('#b', 'y')\n"],
  ["Python block depth", "py", "def a(v):\n    for i in v:\n        go(i)\n        end(i)\n", "def b(v):\n    for i in v:\n        go(i)\n    end(i)\n"],
  ["Python whitespace in a literal", "py", "def a(v):\n    return v.split('  ')\n", "def b(v):\n    return v.split(' ')\n"],
  ["Python async", "py", "async def a(v):\n    return v.strip().lower()\n", "def b(v):\n    return v.strip().lower()\n"],
  ["Python return type", "py", "def a(v) -> int:\n    return v.strip().lower()\n", "def b(v) -> str:\n    return v.strip().lower()\n"],
  ["Python keyword argument names", "py", "def a(size):\n    return box(size=size).area()\n", "def b(width):\n    return box(width=width).area()\n"],
  ["Python decorators", "py", "@cache\ndef a(v):\n    return v.strip().lower()\n", "def b(v):\n    return v.strip().lower()\n"],
  ["Python f-string references", "py", "def a(v):\n    return f'{v}'.strip()\n", "def b(w):\n    return f'{v}'.strip()\n"],
  ["Dart URL in a literal", "dart", "String a(String v) { return v + 'http://a.com'; }", "String b(String v) { return v + 'http://b.com'; }"],
  ["Dart named arguments", "dart", "Box a(int w) { return Box(w: w).pad(); }", "Box b(int h) { return Box(h: h).pad(); }"],
  ["PHP text after # in a literal", "php", "<?php function a($v) { return $v . '#a'; }", "<?php function b($v) { return $v . '#b'; }"],
  ["PHP default values", "php", "<?php function a($v = 1) { return $v * 2 + 1; }", "<?php function b($v = 9) { return $v * 2 + 1; }"],
  ["Go text after // in a literal", "go", "func A(v string) string { return v + \"//a\" }", "func B(v string) string { return v + \"//b\" }"],
  ["Go return type", "go", "func A(v int) int64 { return conv(v) + 1 }", "func B(v int) string { return conv(v) + 1 }"],
  ["Rust return type", "rs", "pub fn a(v: &str) -> A { v.parse().unwrap() }", "pub fn b(v: &str) -> B { v.parse().unwrap() }"],
  ["Rust Self in different types", "rs", "impl A { pub fn a() -> Self { Self::load().fix() } }", "impl B { pub fn b() -> Self { Self::load().fix() } }"],
  ["Rust Self with a where clause", "rs", "impl<F> A<F> where F: Fn(i32) -> bool { pub fn new(f: F) -> Self { Self { f, n: 1 } } }", "impl<F> B<F> where F: Fn(i32) -> bool { pub fn new(f: F) -> Self { Self { f, n: 1 } } }"],
  ["Dart static members of different classes", "dart", "class A {\n  static int a(int v) { return v * _limit + 1; }\n}", "class B {\n  static int b(int v) { return v * _limit + 1; }\n}"],
  ["Dart fields of different classes", "dart", "class A {\n  double a(double v) { return _size.width + v; }\n}", "class B {\n  double b(double v) { return _size.width + v; }\n}"],
  ["Rust field shorthand", "rs", "pub fn a(x: i32) -> P { P { x }.fix() }", "pub fn b(y: i32) -> P { P { y }.fix() }"],
  ["Go map keys", "go", "func A(k string) M { return M{k: 1}.x() }", "func B(j string) M { return M{k: 1}.x() }"],
  ["PHP HTML output", "php", "<?php function a($v) { ?><b>one</b><?php return $v . 'x'; }", "<?php function b($v) { ?><b>two</b><?php return $v . 'x'; }"],
  ["C member names", "c", "int a(T *v) { return v->v + 1; }", "int b(T *w) { return w->w + 1; }"],
  ["TypeScript whitespace in a literal", "ts", "export function a(v: string) { return v.split('  ').pop(); }", "export function b(v: string) { return v.split(' ').pop(); }"],
  ["TypeScript generator", "ts", "export function* a(v: string) { yield v.trim().big(); }", "export function b(v: string) { yield v.trim().big(); }"],
  ["TypeScript default values", "ts", "export function a(v = 1) { return v.toFixed(2).trim(); }", "export function b(v = 9) { return v.toFixed(2).trim(); }"],
  ["TypeScript shorthand properties", "ts", "export function a(x: string) { return send({ x }).id.trim(); }", "export function b(y: string) { return send({ y }).id.trim(); }"],
  ["TypeScript this in different classes", "ts", "export class A { m(v: string) { return this.f(v).trim(); } }", "export class B { m(v: string) { return this.f(v).trim(); } }"],
  ["TypeScript callback that reads an outer name", "ts", "export function a(v: string[]) { return v.map((x) => x + x).pop(); }", "export function b(v: string[]) { return v.map((x) => x + y).pop(); }"],
  ["TypeScript swapped callback parameters", "ts", "export function a(v: number[]) { return v.reduce((x, y) => x - y, 0) + 1; }", "export function b(v: number[]) { return v.reduce((x, y) => y - x, 0) + 1; }"],
  ["TypeScript shadowed names", "ts", "export function a(v: number[], w: number) { return v.map((w) => w + 1).at(w); }", "export function b(v: number[], w: number) { return v.map((x) => w + 1).at(w); }"],
  ["TypeScript destructured keys", "ts", "export function a({ x }: P) { return x.trim().big(); }", "export function b({ y }: P) { return y.trim().big(); }"],
  ["TypeScript destructured defaults", "ts", "export function a({ x = 1 }: P) { return x.big().trim(); }", "export function b({ x = 2 }: P) { return x.big().trim(); }"],
  ["TypeScript types named like a variable", "ts", "export function a(v: any) { const T = f(v); return g(T as T).trim(); }", "export function b(v: any) { const U = f(v); return g(U as U).trim(); }"],
  ["TypeScript labels and elements named like a variable", "tsx", "export function a(div: string) { return <div>{div.trim()}</div>; }", "export function b(p: string) { return <p>{p.trim()}</p>; }"],
  ["TypeScript shorthand assignment defaults", "ts", "export function a(v: any) { let x; ({ x = 1 } = v); return x + v.n; }", "export function b(v: any) { let x; ({ x = 2 } = v); return x + v.n; }"],
  ["TypeScript code read by eval", "ts", "export function a(v: string) { return eval('v').trim() + v; }", "export function b(w: string) { return eval('v').trim() + w; }"],
  ["Python global names", "py", "def a(v):\n    global n\n    n = v.x()\n    return n + 1\n", "def b(v):\n    global m\n    m = v.x()\n    return m + 1\n"],
  ["Python imported names", "py", "def a(v):\n    from os import x\n    return x(v) + 1\n", "def b(v):\n    from os import y\n    return y(v) + 1\n"],
  ["Python local that another function reads as a global", "py", "def a(v):\n    n = v.x()\n    return n + m\n", "def b(v):\n    n = v.x()\n    return m + n\n"],
  ["Python names used by a nested function", "py", "def a(v):\n    n = v.x()\n    return lambda: n + 1\n", "def b(v):\n    m = v.x()\n    return lambda: n + 1\n"],
  ["Python comprehension over a global with the same name", "py", "def a(v):\n    return [x + v for x in x]\n", "def b(v):\n    return [y + v for y in y]\n"],
  ["Python name read after a comprehension", "py", "def a(v):\n    return [x + v for x in v] + x\n", "def b(v):\n    return [y + v for y in v] + y\n"],
  ["Python f-string that prints its expression", "py", "def a(v):\n    return f'{v=}'.strip().x\n", "def b(w):\n    return f'{w=}'.strip().x\n"],
  ["Python f-string dictionary keys", "py", "def a(x):\n    return f\"{d['x']}{x}\".strip().x\n", "def b(y):\n    return f\"{d['y']}{y}\".strip().x\n"],
  ["Python f-string escaped braces", "py", "def a(v):\n    return f'{{v}}{v}'.strip().x\n", "def b(w):\n    return f'{{w}}{w}'.strip().x\n"],
  ["Python f-string format text", "py", "def a(v, d):\n    return f'{v:d}'.strip() + d\n", "def b(v, e):\n    return f'{v:e}'.strip() + e\n"],
  ["Python self in different classes", "py", "class A:\n    def a(self, v):\n        return self.n + v * 2\n", "class B:\n    def b(self, v):\n        return self.n + v * 2\n"],
  ["Python self in classes that share a name", "py", "class A:\n    def a(self, v):\n        return self.n + v * 2\n", "class A:\n    def b(self, v):\n        return self.n + v * 2\n"],
  ["Python decorator over several lines", "py", "@cache(\n    size=1,\n)\ndef a(v):\n    return v.strip().lower()\n", "def b(v):\n    return v.strip().lower()\n"],
  ["PHP escaped variable in a literal", "php", "<?php function a($v) { return \"\\$v\" . $v . 'x'; }", "<?php function b($w) { return \"\\$w\" . $w . 'x'; }"],
  ["Rust braces outside a format macro", "rs", "pub fn a(v: &str) -> String { v.replace(\"{v}\", \"\") + \"x\" }", "pub fn b(w: &str) -> String { w.replace(\"{w}\", \"\") + \"x\" }"],
  ["TypeScript operator grouping", "ts", "export function a(x: number) { return (x + 1) * 2; }", "export function b(x: number) { return x + 1 * 2; }"],
];
for (const [label, extension, target, existing] of DIFFERENT) {
  test(`never an exact match: ${label}`, () => assert.equal(matchKind(extension, target, existing), undefined));
}

const SAME: Array<[string, string, string, string]> = [
  ["Python trailing literal with renamed parameters", "py", "def a(v):\n    v = v.strip()\n    return v.lower() + '!'\n", "def b(w):\n    w = w.strip()\n    return w.lower() + '!' # comment\n"],
  ["Python same inline trailing literal", "py", "def a(v): return v.strip() + '!'", "def b(w): return w.strip() + '!' # comment"],
  ["Python same trailing multiline literal", "py", "def a(v):\n    return v.strip() + \"\"\"!\nhello\"\"\"\n", "def b(w):\n    return w.strip() + \"\"\"!\nhello\"\"\"\n"],
  ["callback variable names", "ts", "export function a(v: number[]) { return v.filter((x) => x > 0).reduce((p, q) => p + q, 0); }", "export function b(w: number[]) { return w.filter((n) => n > 0).reduce((l, r) => l + r, 0); }"],
  ["destructured parameters", "ts", "export function a({ x, y }: P) { return x.trim() + y.trim(); }", "export const b = ({ x, y }: P) => { return x.trim() + y.trim(); };"],
  ["renamed destructured parameters", "ts", "export function a({ x }: P) { return x.trim().big(); }", "export function b({ x: name }: P) { return name.trim().big(); }"],
  ["shadowed names used the same way", "ts", "export function a(v: string) { return (() => { const v = f(); return v.big(); })(); }", "export function b(w: string) { return (() => { const x = f(); return x.big(); })(); }"],
  ["class field functions", "ts", "export class A { a = (v: string) => { return v.trim().big(); }; }", "export function b(v: string) { return v.trim().big(); }"],
  ["a single call with its own constants", "ts", "export const a = (v: string) => v.replace(/[.*+?]/g, 'x');", "export const b = (w: string) => w.replace(/[.*+?]/g, 'x');"],
  ["Python local names", "py", "def a(v):\n    n = v.strip()\n    for i, c in enumerate(n):\n        go(i, c)\n    return f'{n}!'\n", "def b(w):\n    out = w.strip()\n    for x, y in enumerate(out):\n        go(x, y)\n    return f'{out}!'\n"],
  ["Python names from with, except and walrus", "py", "def a(v):\n    try:\n        with open(v) as f:\n            while (l := f.next()):\n                go(l)\n    except E as e:\n        log(e)\n", "def b(w):\n    try:\n        with open(w) as h:\n            while (m := h.next()):\n                go(m)\n    except E as err:\n        log(err)\n"],
  ["Python comprehension names", "py", "def a(v):\n    return [x.y for x in v if x.ok]\n", "def b(w):\n    return [item.y for item in w if item.ok]\n"],
  ["Python methods that do not use self", "py", "class A:\n    def a(self, v):\n        return v.strip().lower()\n", "class B:\n    def b(self, w):\n        return w.strip().lower()\n"],
  ["Rust format macro names", "rs", "pub fn a(v: &str) -> String { format!(\"<{v}>\").trim().into() }", "pub fn b(w: &str) -> String { format!(\"<{w}>\").trim().into() }"],
  ["C return type spacing", "c", "void *a(int v) { return f(v * 2 + 1); }", "void* b(int v) { return f(v * 2 + 1); }"],
  ["arrow expression and declaration", "ts", "export const a = (v: string) => v.trim().toLowerCase();", "export function b(w: string) { return w.trim().toLowerCase(); }"],
  ["quote style and semicolons", "ts", "export function a(v: string) { return v.split('x').pop() }", "export function b(v: string) { return v.split(\"x\").pop(); }"],
  ["separate export list", "ts", "export function a(v: string) { return v.trim().big(); }", "function b(v: string) { return v.trim().big(); }\nexport { b };"],
  ["CommonJS export object", "js", "exports.a = function (v) { return v.trim().big(); };", "function b(v) { return v.trim().big(); }\nmodule.exports = { b };"],
  ["ES module extension", "mjs", "export function a(v) { return v.trim().big(); }", "export function b(w) { return w.trim().big(); }"],
  ["Dart arrow and block", "dart", "String a(String v) => v.trim().toLowerCase();", "String b(String w) { return w.trim().toLowerCase(); }"],
  ["Python after a blank line, with docstring", "py", "import re\n\n\ndef a(v):\n    \"\"\"Clean.\"\"\"\n    return v.strip().lower()\n", "def b(w):\n    return w.strip().lower()  # tidy\n"],
  ["Python parameter defaults with brackets", "py", "def a(v, d=dict()):\n    return v.strip().lower()\n", "def b(w, d=dict()):\n    return w.strip().lower()\n"],
  ["Python CRLF", "py", "def a(v):\r\n    return v.strip().lower()\r\n", "def b(w):\n    return w.strip().lower()\n"],
  ["Rust lifetimes", "rs", "pub fn a<'a>(v: &'a str) -> &'a str { v.trim().trim_end() }", "pub fn b<'a>(w: &'a str) -> &'a str { w.trim().trim_end() }"],
  ["Go receiver names", "go", "func (s *Svc) A(v int) int { return s.n + v*2 }", "func (x *Svc) B(w int) int { return x.n + w*2 }"],
  ["one call with a computed argument", "ts", "export const a = (v: Date) => pad(v.toISOString().slice(0, 10));", "export const b = (w: Date) => pad(w.toISOString().slice(0, 10));"],
  ["PHP after an apostrophe in HTML", "php", "<p>don't</p>\n<?php // it's ?>\n<?php function a($v) { return trim($v) . '!'; }", "<?php function b($v) { return trim($v) . '!'; }"],
  ["C after an apostrophe in a directive", "c", "#error don't\nint a(int v) { return v * 2 + 1; }\n", "int b(int v) { return v * 2 + 1; }\n"],
  ["Dart methods that only use parameters and locals", "dart", "class A {\n  String a(String v) { final t = v.trim(); return t.toLowerCase(); }\n}", "class B {\n  String b(String w) { final t = w.trim(); return t.toLowerCase(); }\n}"],
  ["Rust methods on the same type", "rs", "impl A { pub fn a(&self, v: i32) -> i32 { self.n + v * 2 } }", "impl A { pub fn b(&self, w: i32) -> i32 { self.n + w * 2 } }"],
  ["Dart nested interpolation", "dart", "String a(String v) { return \"${v.replaceAll(\"x\", '')}!\"; }", "String b(String w) { return \"${w.replaceAll(\"x\", '')}!\"; }"],
  ["PHP interpolation", "php", "<?php function a($v) { return trim(\"<$v>\") . '!'; }", "<?php function b($w) { return trim(\"<$w>\") . '!'; }"],
];
for (const [label, extension, target, existing] of SAME) {
  test(`exact match: ${label}`, () => assert.equal(matchKind(extension, target, existing), "exact"));
}

test("Python suite ends before a following module literal and function", () => {
  const source = "def a(v):\n    return v.strip() + '!'\n\n# module comment\n'not part of a'\ndef b(w): return w.strip() + '?'\n";
  const result = extractSource("a.py", source).functions;
  assert.deepEqual(result.map((fn) => [fn.name, fn.startLine, fn.endLine]), [["a", 1, 2], ["b", 6, 6]]);
  assert.doesNotMatch(result[0].normalizedBody, /not part of a/);
  assert.match(result[0].normalizedBody, /'!'/);
  assert.match(result[1].normalizedBody, /'\?'/);
});

test("reports the line a helper starts on, not the line before it", () => {
  for (const [path, source] of [
    ["a.dart", "// one\n\nString a(String v) {\n  return v.trim().toLowerCase();\n}\n"],
    ["a.rs", "// one\n\npub fn a(v: &str) -> String {\n  v.trim().to_lowercase()\n}\n"],
    ["a.c", "// one\n\nchar *a(char *v) {\n  return trim(lower(v));\n}\n"],
    ["a.py", "# one\n\ndef a(v):\n    if v:\n        pass\n    return v.strip().lower()\n"],
  ]) {
    assert.equal(extractSource(path, source).functions[0]?.startLine, 3, path);
  }
});

test("ignores code inside comments and literals, and braces inside literals", () => {
  const php = extractSource("a.php", "<?php\n// function ghost($v) { return 1; }\n$s = 'function ghost2($v) { }';\nfunction real($v) { return trim('}' . $v); }\n");
  assert.deepEqual(php.functions.map((fn) => fn.name), ["real"]);
});

test("does not suggest empty, constant, or private helpers", () => {
  assert.equal(extractSource("a.ts", "export function a(v: string) {}").functions[0].trivial, true);
  assert.equal(extractSource("a.go", "func A(v int) int { return 0 }").functions[0].trivial, true);
  assert.equal(extractSource("a.py", "def a(v):\n    pass\n").functions[0].trivial, true);
  assert.equal(extractSource("a.go", "func A(v int) []int { return []int{} }").functions[0].trivial, false);
  assert.equal(extractSource("a.py", "def a(v):\n    return []\n").functions[0].trivial, true);
  assert.equal(extractSource("a.ts", "export function a(v: string) { return this.api.send(v, this.key); }").functions[0].trivial, true);
  assert.equal(extractSource("a.php", "<?php class A { private function a($v) { return trim($v) . 'x'; } }").functions[0].exported, false);
});

test("skips C functions that depend on the preprocessor", () => {
  const result = extractSource("a.c", "int a(int v) {\n#ifdef X\n  return v + 1;\n#else\n  return v + 2;\n#endif\n}\n");
  assert.equal(result.functions.length, 0);
  assert.equal(result.skipped[0].reason, "uses preprocessor directives");
});

test("reads malformed source without throwing", () => {
  for (const extension of ["ts", "js", "dart", "php", "c", "rs", "go", "py"]) {
    for (const source of ["", "\0", "def a(", "function a(", "func A(v int) {", "pub fn a(v: &str) {'", "\"", "'''", "/*", "<<<X\n", "f\"{", "'${", "}}}))"]) {
      assert.doesNotThrow(() => extractSource(`a.${extension}`, source), `${extension}: ${source}`);
    }
  }
});

test("does not index functions nested inside other functions", () => {
  const dart = extractSource("a.dart", "String outer(String v) {\n  String inner(String w) { return w.trim() + v; }\n  return inner(v) + v;\n}\n");
  assert.deepEqual(dart.functions.map((fn) => fn.name), ["outer"]);
});

test("reads repetitive or deeply nested source quickly and without throwing", () => {
  const repeat = (value: string): string => value.repeat(Math.ceil(100_000 / value.length));
  const sources = [repeat("a\n"), `f${repeat(" ")}`, repeat("A<"), repeat("class A "), repeat("("), repeat("'${"), `f"${repeat("{ ")}`, repeat("int a(int b) {"), repeat("def a(\n"), repeat("a*"), repeat("'\n")];
  for (const extension of ["dart", "php", "c", "rs", "go", "py", "ts"]) {
    for (const source of sources) {
      const started = Date.now();
      extractSource(`a.${extension}`, source);
      assert.ok(Date.now() - started < 5000, `${extension}: ${source.slice(0, 12)}`);
    }
  }
  assert.equal(extractSource("a.ts", repeat("(")).diagnostics[0].code, "PARSE_FAILED");
});

test("Go grouped names and explicitly repeated parameter types have the same signature", () => {
  assert.equal(matchKind("go", "func A(a, b int) int { return (a+b)*2 }", "func B(x int, y int) int { return (x+y)*2 }"), "exact");
  assert.equal(matchKind("go", "func A(a, b string) string { return a+b+\"!\" }", "func B(x string, y string) string { return x+y+\"!\" }"), "exact");
  assert.equal(matchKind("go", "func A(a, b int) int { return (a+int(b))*2 }", "func B(x int, y int64) int { return (x+int(y))*2 }"), undefined);
});

test("Go unnamed parameters keep the actual type, not a fictional parameter name", () => {
  const body = " { a := 7; return a*2 }";
  assert.equal(matchKind("go", "func A(int) int"+body, "func B(string) int"+body), undefined);
  assert.equal(matchKind("go", "func A(pkg.First) int"+body, "func B(pkg.Second) int"+body), undefined);
  assert.equal(matchKind("go", "func A([]int) int"+body, "func B([]string) int"+body), undefined);
  assert.equal(matchKind("go", "func A(int, string) int"+body, "func B(x int, y string) int"+body), "exact");
  // An unnamed parameter type must not be rewritten in the body as a value reference.
  assert.equal(matchKind("go", "func A(int) int { return int(1.0)*2 }", "func B(string) int { return int(1.0)*2 }"), undefined);
});

test("Go receivers retain unnamed receiver type and grouped named method parameters", () => {
  assert.equal(matchKind("go", "func (*Service) A(v int) int { return v*2+1 }", "func (*Other) B(v int) int { return v*2+1 }"), undefined);
  assert.equal(matchKind("go", "func (s *Service) A(a, b int) int { return s.n+a+b }", "func (x *Service) B(y int, z int) int { return x.n+y+z }"), "exact");
});

test("Go parameter types retain compound and generic type shapes and separate methods from functions", () => {
  const body = " { x := 7; return x*2 }";
  for (const [left, right] of [
    ["[]int", "[]string"], ["map[string]int", "map[string]string"],
    ["chan<- int", "<-chan int"], ["Box[int]", "Box[string]"],
    ["func(int) string", "func(string) string"], ["...int", "...string"],
  ]) {
    assert.equal(matchKind("go", `func A(${left}) int${body}`, `func B(${right}) int${body}`), undefined, left);
    assert.equal(matchKind("go", `func A(v ${left}) int${body}`, `func B(${left}) int${body}`), "exact", left);
  }
  assert.equal(matchKind("go", "func (s *Service) A(v int) int { return s.n+v*2 }", "func B(s *Service, v int) int { return s.n+v*2 }"), undefined);
});

test("Go blank parameter identifiers are not rewritten in the body", () => {
  const left = extractSource("a.go", "func A(_ int, n int) int { _ = n; return n*2 }").functions[0];
  assert.ok(left);
  assert.match(left.normalizedBody, /^_ = __param_1/);
  assert.doesNotMatch(left.normalizedBody, /__param_0/);
});
