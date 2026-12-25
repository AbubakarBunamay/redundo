import ts from "typescript";
import type { Diagnostic, FunctionCandidate, Language } from "../types";
import { fingerprintOf } from "./lexer";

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
    (ts.isPropertyDeclaration(parent) && parent.name === node) ||
    (ts.isAccessor(parent) && parent.name === node) ||
    (ts.isBindingElement(parent) && parent.propertyName === node) ||
    (ts.isJsxAttribute(parent) && parent.name === node) ||
    (ts.isQualifiedName(parent) && parent.right === node) ||
    (ts.isEnumMember(parent) && parent.name === node)
  );
}

function hasParameterShadowing(body: ts.ConciseBody, parameters: Set<string>): boolean {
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

function hasNestedFunction(body: ts.ConciseBody): boolean {
  let nested = false;
  const visit = (node: ts.Node): void => {
    if (nested) return;
    if (ts.isFunctionLike(node)) { nested = true; return; }
    ts.forEachChild(node, visit);
  };
  visit(body);
  return nested;
}

function localNames(body: ts.ConciseBody, parameters: string[]): string[] {
  if (hasNestedFunction(body)) return [];
  const names: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && !parameters.includes(node.name.text)) names.push(node.name.text);
    ts.forEachChild(node, visit);
  };
  visit(body);
  return [...new Set(names)];
}

interface CanonicalBody { structure: string; words: string; }

/** Serializes syntax structure and token text, so whitespace inside literals and operator grouping both count. */
function canonicalizeBody(body: ts.ConciseBody, parameters: string[]): CanonicalBody {
  const source = body.getSourceFile();
  const names = new Map(parameters.map((name, index) => [name, `__param_${index}`]));
  localNames(body, parameters).forEach((name, index) => names.set(name, `__local_${index}`));
  const words: string[] = [];
  const leaf = (value: string): string => { words.push(value); return value; };
  const visit = (node: ts.Node): string => {
    if (ts.isIdentifier(node)) return leaf(isPropertyName(node) ? node.text : names.get(node.text) ?? node.text);
    if (ts.isStringLiteral(node) && !ts.isJsxAttribute(node.parent)) return leaf(JSON.stringify(node.text));
    if (ts.isShorthandPropertyAssignment(node) && names.has(node.name.text)) return `[${node.kind} ${leaf(node.name.text)} : ${leaf(names.get(node.name.text)!)}]`;
    const children = node.getChildren(source).filter((child) => child.kind < ts.SyntaxKind.FirstJSDocNode || child.kind > ts.SyntaxKind.LastJSDocNode);
    if (children.length === 0) return leaf(node.getText(source));
    const kept = children.filter((child, index) => {
      if (child.kind === ts.SyntaxKind.SemicolonToken) return ts.isForStatement(node);
      const trailingComma = child.kind === ts.SyntaxKind.CommaToken && index === children.length - 1 && index > 0;
      return !trailingComma || ts.isOmittedExpression(children[index - 1]);
    }).map((child) => ts.isReturnStatement(node) && ts.isExpression(child) ? withoutParentheses(child) : child);
    return `[${node.kind} ${kept.map(visit).join(" ")}]`;
  };
  if (ts.isBlock(body)) {
    const structure = body.statements.map(visit).join(" ");
    return { structure, words: words.join(" ") };
  }
  // `=> value` and `{ return value; }` are the same implementation.
  const structure = `[${ts.SyntaxKind.ReturnStatement} ${leaf("return")} ${visit(withoutParentheses(body))}]`;
  return { structure, words: words.join(" ") };
}

function withoutParentheses(expression: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(expression) ? withoutParentheses(expression.expression) : expression;
}

function returnedExpression(body: ts.ConciseBody): ts.Expression | undefined {
  if (!ts.isBlock(body)) return withoutParentheses(body);
  const statement = body.statements[0];
  if (body.statements.length !== 1 || !ts.isReturnStatement(statement) || !statement.expression) return undefined;
  return withoutParentheses(statement.expression);
}

function isTrivialFunction(body: ts.ConciseBody): boolean {
  if (ts.isBlock(body) && body.statements.length === 0) return true;
  const expression = returnedExpression(body);
  if (!expression) return false;
  if (ts.isIdentifier(expression) || ts.isLiteralExpression(expression)) return true;
  if ([ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(expression.kind)) return true;
  if (ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.expression)) return true;
  return ts.isCallExpression(expression) && ts.isIdentifier(expression.expression) && expression.arguments.length <= 2 && expression.arguments.every(isSimpleArgument);
}

function isSimpleArgument(expression: ts.Expression): boolean {
  return ts.isIdentifier(expression) || ts.isLiteralExpression(expression) || (ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.expression));
}

/** Describes `this`, which refers to a different object in each class or function. */
function receiverOf(node: ts.Node, body: ts.ConciseBody): string {
  let found = false;
  const visit = (child: ts.Node): void => {
    if (child.kind === ts.SyntaxKind.ThisKeyword || child.kind === ts.SyntaxKind.SuperKeyword) found = true;
    if (!found) ts.forEachChild(child, visit);
  };
  visit(body);
  if (!found) return "";
  return ts.isClassLike(node.parent) ? `this=${node.parent.name?.text ?? "anonymous"}` : "this=function";
}

type FunctionNode = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression | ts.MethodDeclaration;

function makeFunction(source: ts.SourceFile, path: string, name: string, node: FunctionNode, exported: boolean, language: Language): TypeScriptFunction | undefined {
  if (!node.body || !node.parameters.every((parameter) => ts.isIdentifier(parameter.name))) return undefined;
  const parameterNames = node.parameters.map((parameter) => (parameter.name as ts.Identifier).text);
  if (hasParameterShadowing(node.body, new Set(parameterNames))) return undefined;
  const start = node.getStart(source);
  const end = node.end;
  const canonical = canonicalizeBody(node.body, parameterNames);
  const textOf = (part: ts.Node | undefined): string => part?.getText(source).replace(/\s+/g, " ").trim() ?? "unknown";
  const shapes = node.parameters.map((parameter) => {
    const presence = parameter.questionToken ? "optional" : parameter.dotDotDotToken ? "rest" : "required";
    return `${presence} ${textOf(parameter.type)}${parameter.initializer ? ` = ${parameter.initializer.getText(source)}` : ""}`;
  });
  const signature = [
    node.parameters.length,
    shapes.join(","),
    textOf(node.type),
    `${hasModifier(node, ts.SyntaxKind.AsyncKeyword) ? "async" : "sync"}${node.asteriskToken ? " generator" : ""}`,
    node.typeParameters?.map(textOf).join(",") ?? "",
    receiverOf(node, node.body),
  ].join(":");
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
    fingerprint: fingerprintOf(signature, canonical.structure),
    normalizedBody: canonical.words,
    trivial: isTrivialFunction(node.body),
  };
}

/** Matches `exports` and `module.exports`. */
function isCommonJsExports(node: ts.Node): boolean {
  if (ts.isIdentifier(node)) return node.text === "exports";
  return ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "module" && node.name.text === "exports";
}

/** Collects top-level names exported separately from their declaration. */
function separatelyExportedNames(source: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  const add = (node: ts.Node | undefined): void => { if (node && ts.isIdentifier(node)) names.add(node.text); };
  for (const statement of source.statements) {
    if (ts.isExportDeclaration(statement) && !statement.moduleSpecifier && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      for (const element of statement.exportClause.elements) add(element.propertyName ?? element.name);
    } else if (ts.isExportAssignment(statement)) add(statement.expression);
    else if (ts.isExpressionStatement(statement) && ts.isBinaryExpression(statement.expression) && statement.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const { left, right } = statement.expression;
      if (ts.isPropertyAccessExpression(left) && isCommonJsExports(left.expression)) add(right);
      if (!isCommonJsExports(left)) continue;
      add(right);
      if (ts.isObjectLiteralExpression(right)) {
        for (const property of right.properties) {
          if (ts.isShorthandPropertyAssignment(property)) add(property.name);
          if (ts.isPropertyAssignment(property)) add(property.initializer);
        }
      }
    }
  }
  return names;
}

function methodName(node: ts.MethodDeclaration): string | undefined {
  if (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name) || ts.isNumericLiteral(node.name)) return node.name.text;
  return undefined;
}

function isPublicClassMethod(node: ts.MethodDeclaration, exportedNames: Set<string>): boolean {
  if (hasModifier(node, ts.SyntaxKind.PrivateKeyword) || hasModifier(node, ts.SyntaxKind.ProtectedKeyword)) return false;
  if (!ts.isClassDeclaration(node.parent)) return false;
  return hasModifier(node.parent, ts.SyntaxKind.ExportKeyword) || (ts.isSourceFile(node.parent.parent) && exportedNames.has(node.parent.name?.text ?? ""));
}

export function extractTypeScript(path: string, text: string, language: "typescript" | "javascript" = "typescript"): ExtractedFile {
  const scriptKind = path.endsWith(".tsx") || path.endsWith(".jsx") ? (language === "javascript" ? ts.ScriptKind.JSX : ts.ScriptKind.TSX) : language === "javascript" ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, scriptKind);
  const parseDiagnostics = (source as ts.SourceFile & { parseDiagnostics?: ts.Diagnostic[] }).parseDiagnostics ?? [];
  const diagnostics: Diagnostic[] = parseDiagnostics.slice(0, 1).map((diagnostic: ts.Diagnostic) => ({
    code: "TS_PARSE_ERROR",
    severity: "warning",
    path,
    message: `${ts.flattenDiagnosticMessageText(diagnostic.messageText, " ")}${parseDiagnostics.length > 1 ? ` (and ${parseDiagnostics.length - 1} more syntax errors)` : ""}`,
  }));
  const exportedNames = separatelyExportedNames(source);
  const functions: TypeScriptFunction[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionDeclaration(node) && node.name) {
      const found = makeFunction(source, path, node.name.text, node, hasModifier(node, ts.SyntaxKind.ExportKeyword) || (ts.isSourceFile(node.parent) && exportedNames.has(node.name.text)), language);
      if (found) functions.push(found);
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) {
      const statement = node.parent.parent;
      const exported = hasModifier(statement, ts.SyntaxKind.ExportKeyword) || (ts.isSourceFile(statement.parent) && exportedNames.has(node.name.text));
      const found = makeFunction(source, path, node.name.text, node.initializer, exported, language);
      if (found) functions.push(found);
    } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(node.left) && isCommonJsExports(node.left.expression) && (ts.isArrowFunction(node.right) || ts.isFunctionExpression(node.right))) {
      const found = makeFunction(source, path, node.left.name.text, node.right, true, language);
      if (found) functions.push(found);
    } else if (ts.isMethodDeclaration(node)) {
      const name = methodName(node);
      if (name) {
        const found = makeFunction(source, path, name, node, isPublicClassMethod(node, exportedNames), language);
        if (found) functions.push(found);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { functions, diagnostics };
}
