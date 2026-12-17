import ts from "typescript";
import { createHash } from "node:crypto";
import type { Diagnostic, FunctionCandidate, Language, SourceReference } from "../types";

export type TypeScriptFunction = FunctionCandidate;

export interface ExtractedFile {
  functions: TypeScriptFunction[];
  diagnostics: Diagnostic[];
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  const modifiers = (node as ts.Node & { modifiers?: ts.NodeArray<ts.ModifierLike> }).modifiers;
  return (modifiers ?? []).some((modifier) => modifier.kind === kind);
}

function lineOf(source: ts.SourceFile, position: number): number {
  return source.getLineAndCharacterOfPosition(position).line + 1;
}

function isPropertyName(node: ts.Identifier): boolean {
  const parent = node.parent;
  return (
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    (ts.isPropertyAssignment(parent) && parent.name === node) ||
    (ts.isMethodDeclaration(parent) && parent.name === node) ||
    (ts.isMethodSignature(parent) && parent.name === node) ||
    (ts.isPropertySignature(parent) && parent.name === node) ||
    (ts.isShorthandPropertyAssignment(parent) && parent.name === node) ||
    (ts.isQualifiedName(parent) && parent.right === node) ||
    (ts.isEnumMember(parent) && parent.name === node)
  );
}

function isDeclarationName(node: ts.Identifier): boolean {
  const parent = node.parent;
  return (
    (ts.isVariableDeclaration(parent) && parent.name === node) ||
    (ts.isFunctionDeclaration(parent) && parent.name === node) ||
    (ts.isParameter(parent) && parent.name === node) ||
    (ts.isBindingElement(parent) && parent.name === node) ||
    (ts.isImportClause(parent) && parent.name === node) ||
    (ts.isImportSpecifier(parent) && parent.name === node) ||
    (ts.isTypeParameterDeclaration(parent) && parent.name === node) ||
    false
  );
}

function hasParameterShadowing(body: ts.Block, parameters: Set<string>): boolean {
  let shadowed = false;
  const visit = (node: ts.Node): void => {
    if (shadowed) return;
    if (ts.isFunctionLike(node) && (node as ts.FunctionLikeDeclaration).body && (node as ts.FunctionLikeDeclaration).body !== body) {
      for (const parameter of node.parameters) {
        if (ts.isIdentifier(parameter.name) && parameters.has(parameter.name.text)) shadowed = true;
      }
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && parameters.has(node.name.text)) shadowed = true;
    if (ts.isBindingElement(node) && ts.isIdentifier(node.name) && parameters.has(node.name.text)) shadowed = true;
    ts.forEachChild(node, visit);
  };
  visit(body);
  return shadowed;
}

function hasNestedFunction(body: ts.Block): boolean {
  let nested = false;
  const visit = (node: ts.Node): void => {
    if (nested) return;
    if (node !== body && ts.isFunctionLike(node)) { nested = true; return; }
    ts.forEachChild(node, visit);
  };
  visit(body);
  return nested;
}

function localNames(body: ts.Block, parameters: string[]): string[] {
  if (hasNestedFunction(body)) return [];
  const names: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && !parameters.includes(node.name.text)) names.push(node.name.text);
    ts.forEachChild(node, visit);
  };
  visit(body);
  return [...new Set(names)];
}

function canonicalizeBody(body: ts.Block, parameters: string[]): string {
  const parameterMap = new Map(parameters.map((name, index) => [name, `__param_${index}`]));
  const localMap = new Map(localNames(body, parameters).map((name, index) => [name, `__local_${index}`]));
  const transformed = ts.transform(body, [(context) => {
    const visit: ts.Visitor = (node: ts.Node) => {
      if (ts.isIdentifier(node) && !isPropertyName(node)) {
        const replacement = parameterMap.get(node.text) ?? localMap.get(node.text);
        const isLocalDeclaration = localMap.has(node.text) && isDeclarationName(node);
        if (replacement && (!isDeclarationName(node) || isLocalDeclaration)) return ts.factory.createIdentifier(replacement);
      }
      return ts.visitEachChild(node, visit, context);
    };
    return (node) => ts.visitNode(node, visit) as ts.Block;
  }]);
  const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed, removeComments: true });
  const normalized = printer.printNode(ts.EmitHint.Unspecified, transformed.transformed[0], body.getSourceFile());
  transformed.dispose();
  return normalized.replace(/\s+/g, " ").trim();
}

function isTrivialFunction(body: ts.Block, parameterCount: number): boolean {
  if (body.statements.length !== 1) return false;
  const statement = body.statements[0];
  if (!ts.isReturnStatement(statement) || !statement.expression) return false;
  const expression = statement.expression;
  if (ts.isStringLiteral(expression) || ts.isNumericLiteral(expression) || expression.kind === ts.SyntaxKind.TrueKeyword || expression.kind === ts.SyntaxKind.FalseKeyword || expression.kind === ts.SyntaxKind.NullKeyword) return true;
  if (ts.isIdentifier(expression) && parameterCount === 1) return true;
  if (ts.isCallExpression(expression) && ts.isIdentifier(expression.expression) && expression.arguments.length <= 2) return true;
  return false;
}

function makeFunction(source: ts.SourceFile, path: string, name: string, node: ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression | ts.MethodDeclaration, exported: boolean, language: Language): TypeScriptFunction | undefined {
  if (!node.body || !ts.isBlock(node.body) || !node.parameters.every((parameter) => ts.isIdentifier(parameter.name))) return undefined;
  const parameterNames = node.parameters.map((parameter) => (parameter.name as ts.Identifier).text);
  if (hasParameterShadowing(node.body, new Set(parameterNames))) return undefined;
  const start = node.getStart(source);
  const end = node.end;
  const body = node.body;
  const canonical = canonicalizeBody(body, parameterNames);
  const parameterTypes = node.parameters.map((parameter) => parameter.type?.getText(source).replace(/\s+/g, " ").trim() ?? "unknown");
  const returnType = node.type?.getText(source).replace(/\s+/g, " ").trim() ?? "unknown";
  const signature = `${node.parameters.length}:${node.parameters.map((parameter) => parameter.questionToken ? "optional" : parameter.dotDotDotToken ? "rest" : "required").join(",")}:${parameterTypes.join(",")}:${returnType}:${hasModifier(node, ts.SyntaxKind.AsyncKeyword) ? "async" : "sync"}`;
  return {
    name,
    path,
    startLine: lineOf(source, start),
    endLine: lineOf(source, end),
    start,
    end,
    exported,
    language,
    parameterCount: node.parameters.length,
    signature,
    fingerprint: createHash("sha256").update(`${signature}\n${canonical}`).digest("hex"),
    normalizedBody: canonical,
    trivial: isTrivialFunction(body, node.parameters.length),
  };
}

function methodName(node: ts.MethodDeclaration): string | undefined {
  if (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name) || ts.isNumericLiteral(node.name)) return node.name.text;
  return undefined;
}

function isPublicClassMethod(node: ts.MethodDeclaration): boolean {
  if (hasModifier(node, ts.SyntaxKind.PrivateKeyword) || hasModifier(node, ts.SyntaxKind.ProtectedKeyword)) return false;
  return ts.isClassDeclaration(node.parent) && hasModifier(node.parent, ts.SyntaxKind.ExportKeyword);
}

export function extractTypeScript(path: string, text: string, language: "typescript" | "javascript" = "typescript"): ExtractedFile {
  const scriptKind = path.endsWith(".tsx") || path.endsWith(".jsx") ? (language === "javascript" ? ts.ScriptKind.JSX : ts.ScriptKind.TSX) : language === "javascript" ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, scriptKind);
  const parseDiagnostics = (source as ts.SourceFile & { parseDiagnostics?: ts.Diagnostic[] }).parseDiagnostics ?? [];
  const diagnostics: Diagnostic[] = parseDiagnostics.map((diagnostic: ts.Diagnostic) => ({
    code: "TS_PARSE_ERROR",
    severity: "warning",
    path,
    message: ts.flattenDiagnosticMessageText(diagnostic.messageText, " "),
  }));
  const functions: TypeScriptFunction[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name) {
      const found = makeFunction(source, path, node.name.text, node, hasModifier(node, ts.SyntaxKind.ExportKeyword), language);
      if (found) functions.push(found);
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) {
      const found = makeFunction(source, path, node.name.text, node.initializer, hasModifier(node.parent.parent, ts.SyntaxKind.ExportKeyword), language);
      if (found) functions.push(found);
    } else if (ts.isMethodDeclaration(node)) {
      const name = methodName(node);
      if (name) {
        const found = makeFunction(source, path, name, node, isPublicClassMethod(node), language);
        if (found) functions.push(found);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { functions, diagnostics };
}

export function referenceOf(fn: TypeScriptFunction): SourceReference {
  return { path: fn.path, name: fn.name, startLine: fn.startLine, endLine: fn.endLine };
}
