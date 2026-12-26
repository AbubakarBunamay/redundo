import ts from "typescript";
import type { Access, Diagnostic, FunctionCandidate, Language, Signature, SkippedFunction } from "../types";
import { fingerprintOf, signatureText } from "./lexer";

export type TypeScriptFunction = FunctionCandidate;

export interface ExtractedFile {
  functions: TypeScriptFunction[];
  skipped: SkippedFunction[];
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

type Scopes = Map<ts.Node, Map<string, object>>;

/** Records which scope declares each name, so that a name is only ever rewritten where it refers to that declaration. */
function scopesOf(root: FunctionNode): Scopes {
  const scopes: Scopes = new Map();
  const declare = (scope: ts.Node, name: string): void => {
    const names = scopes.get(scope) ?? new Map<string, object>();
    if (!names.has(name)) names.set(name, {});
    scopes.set(scope, names);
  };
  const declarePattern = (scope: ts.Node, name: ts.BindingName): void => {
    if (ts.isIdentifier(name)) { declare(scope, name.text); return; }
    for (const element of name.elements) if (ts.isBindingElement(element)) declarePattern(scope, element.name);
  };
  const visit = (node: ts.Node, functionScope: ts.Node, blockScope: ts.Node): void => {
    let inFunction = functionScope;
    let inBlock = blockScope;
    if (ts.isFunctionLike(node)) {
      if (node !== root && ts.isFunctionDeclaration(node) && node.name) declare(blockScope, node.name.text);
      if (node !== root && ts.isFunctionExpression(node) && node.name) declare(node, node.name.text);
      for (const parameter of node.parameters) declarePattern(node, parameter.name);
      inFunction = node;
      inBlock = node;
    } else if (ts.isClassDeclaration(node) || ts.isEnumDeclaration(node)) {
      if (node.name) declare(blockScope, node.name.text);
    } else if (ts.isClassExpression(node)) {
      if (node.name) declare(node, node.name.text);
    } else if (ts.isBlock(node) || ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node) || ts.isCaseBlock(node) || ts.isCatchClause(node)) {
      inBlock = node;
    } else if (ts.isClassStaticBlockDeclaration(node)) {
      inFunction = node;
      inBlock = node;
    } else if (ts.isVariableDeclaration(node)) {
      const blockScoped = ts.isCatchClause(node.parent) || (node.parent.flags & ts.NodeFlags.BlockScoped) !== 0;
      declarePattern(blockScoped ? blockScope : functionScope, node.name);
    }
    ts.forEachChild(node, (child) => visit(child, inFunction, inBlock));
  };
  visit(root, root, root);
  return scopes;
}

function resolve(node: ts.Identifier, root: FunctionNode, scopes: Scopes): object | undefined {
  for (let current: ts.Node = node.parent; ; current = current.parent) {
    const found = scopes.get(current)?.get(node.text);
    if (found) return found;
    if (current === root) return undefined;
  }
}

/** True when an identifier is a name in the syntax, such as a property or label, and not a reference to a variable. */
function isNameOnly(node: ts.Identifier): boolean {
  const parent = node.parent;
  return isPropertyName(node)
    || ts.isMetaProperty(parent)
    || ts.isBreakOrContinueStatement(parent)
    || (ts.isLabeledStatement(parent) && parent.label === node)
    || ((ts.isJsxOpeningLikeElement(parent) || ts.isJsxClosingElement(parent)) && /^[a-z]/.test(node.text));
}

function usesEval(root: ts.Node): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "eval") found = true;
    if (!found) ts.forEachChild(node, visit);
  };
  visit(root);
  return found;
}

interface CanonicalFunction { parameters: string[]; structure: string; words: string; }

/** Serializes syntax structure and token text, so whitespace inside literals and operator grouping both count. */
function canonicalize(root: FunctionNode, body: ts.ConciseBody): CanonicalFunction {
  const source = root.getSourceFile();
  const scopes: Scopes = usesEval(body) ? new Map() : scopesOf(root);
  const names = new Map<object, string>();
  let prefix = "__param_";
  let count = 0;
  let words: string[] = [];
  const leaf = (value: string): string => { words.push(value); return value; };
  const reference = (node: ts.Identifier): string | undefined => {
    const binding = resolve(node, root, scopes);
    if (!binding) return undefined;
    if (!names.has(binding)) names.set(binding, `${prefix}${count++}`);
    return names.get(binding);
  };
  const visit = (node: ts.Node, inType = false): string => {
    // Types live in a separate namespace, so a variable with the same name is a different thing.
    const typed = ts.isTypeQueryNode(node) ? false : inType || (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node));
    if (ts.isIdentifier(node)) return leaf(isNameOnly(node) || inType ? node.text : reference(node) ?? node.text);
    if (ts.isStringLiteral(node) && !ts.isJsxAttribute(node.parent)) return leaf(JSON.stringify(node.text));
    if (ts.isShorthandPropertyAssignment(node) && reference(node.name)) {
      const fallback = node.objectAssignmentInitializer ? ` = ${visit(node.objectAssignmentInitializer)}` : "";
      return `[${ts.SyntaxKind.PropertyAssignment} ${leaf(node.name.text)} : ${leaf(reference(node.name)!)}${fallback}]`;
    }
    // `{ a }` reads the property `a` whatever the variable is called, so it is written out as `{ a: variable }`.
    const shorthand = ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent) && !node.propertyName && !node.dotDotDotToken && ts.isIdentifier(node.name)
      ? `${leaf(node.name.text)} : ` : "";
    const children = node.getChildren(source).filter((child) => child.kind < ts.SyntaxKind.FirstJSDocNode || child.kind > ts.SyntaxKind.LastJSDocNode);
    if (children.length === 0) return leaf(node.getText(source));
    const kept = children.filter((child, index) => {
      if (child.kind === ts.SyntaxKind.SemicolonToken) return ts.isForStatement(node);
      const trailingComma = child.kind === ts.SyntaxKind.CommaToken && index === children.length - 1 && index > 0;
      return !trailingComma || ts.isOmittedExpression(children[index - 1]);
    }).map((child) => ts.isReturnStatement(node) && ts.isExpression(child) ? withoutParentheses(child) : child);
    return `[${node.kind} ${shorthand}${kept.map((child) => visit(child, typed)).join(" ")}]`;
  };
  const parameters = root.parameters.map((parameter) => {
    const name = visit(parameter.name);
    const presence = parameter.dotDotDotToken ? "rest " : "";
    return `${presence}${ts.isIdentifier(parameter.name) ? "_" : name}${parameter.initializer ? ` = ${visit(parameter.initializer)}` : ""}`;
  });
  words = [];
  prefix = "__local_";
  count = 0;
  // `=> value` and `{ return value; }` are the same implementation.
  const structure = ts.isBlock(body) ? body.statements.map((statement) => visit(statement)).join(" ")
    : `[${ts.SyntaxKind.ReturnStatement} ${leaf("return")} ${visit(withoutParentheses(body))}]`;
  return { parameters, structure, words: words.join(" ") };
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

/** Matches a name or a plain member read such as `this.state.zoom`. */
function isMember(node: ts.Expression): boolean {
  return ts.isIdentifier(node) || node.kind === ts.SyntaxKind.ThisKeyword || node.kind === ts.SyntaxKind.SuperKeyword || (ts.isPropertyAccessExpression(node) && isMember(node.expression));
}

function isConstant(node: ts.Expression): boolean {
  if (ts.isArrayLiteralExpression(node)) return node.elements.length === 0;
  if (ts.isObjectLiteralExpression(node)) return node.properties.length === 0;
  return ts.isLiteralExpression(node) || [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(node.kind);
}

/** Constants, plain member reads, and functions that only pass their arguments on are too small to be useful suggestions. */
function isTrivialFunction(body: ts.ConciseBody): boolean {
  if (ts.isBlock(body) && body.statements.length === 0) return true;
  const only = ts.isBlock(body) && body.statements.length === 1 ? body.statements[0] : undefined;
  const returned = only && ts.isExpressionStatement(only) ? withoutParentheses(only.expression) : returnedExpression(body);
  if (!returned) return false;
  const expression = ts.isAwaitExpression(returned) ? withoutParentheses(returned.expression) : returned;
  if (isMember(expression) || isConstant(expression)) return true;
  // A plain call may add constants. A call on an object must only pass names on, since `v.replace(/x/, "y")` is a real helper.
  return ts.isCallExpression(expression) && isMember(expression.expression)
    && expression.arguments.every((argument) => (ts.isIdentifier(expression.expression) && expression.arguments.length <= 2 && isConstant(argument)) || isMember(ts.isSpreadElement(argument) ? argument.expression : argument));
}

const UNNAMED_CLASS = "unnamed class";

/** Describes `this`, which refers to a different object in each class or function. */
function receiverOf(node: ts.Node, body: ts.ConciseBody): string {
  let found = false;
  const visit = (child: ts.Node): void => {
    if (child.kind === ts.SyntaxKind.ThisKeyword || child.kind === ts.SyntaxKind.SuperKeyword) found = true;
    if (!found) ts.forEachChild(child, visit);
  };
  visit(body);
  if (!found) return "";
  const declaring = classOf(node);
  if (declaring) return declaring.name?.text ?? UNNAMED_CLASS;
  return ts.isArrowFunction(node) ? "the surrounding code" : "its caller";
}

/** Returns the class that declares a method, or a function stored in a class field. */
function classOf(node: ts.Node): ts.ClassLikeDeclaration | undefined {
  const member = ts.isPropertyDeclaration(node.parent) ? node.parent.parent : node.parent;
  return ts.isClassLike(member) ? member : undefined;
}

type FunctionNode = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression | ts.MethodDeclaration;

interface Placement { name: string; access: Access; nested: boolean; }

function makeFunction(source: ts.SourceFile, path: string, node: FunctionNode, placement: Placement, language: Language): TypeScriptFunction | undefined {
  if (!node.body) return undefined;
  const start = node.getStart(source);
  const end = node.end;
  const canonical = canonicalize(node, node.body);
  const textOf = (part: ts.Node | undefined): string => part?.getText(source).replace(/\s+/g, " ").trim() ?? "";
  const declaring = classOf(node);
  const container = declaring ? declaring.name?.text ?? UNNAMED_CLASS : "";
  const owner = receiverOf(node, node.body);
  const shape: Signature = {
    parameters: node.parameters.map((parameter) => `${textOf(parameter.type)}${parameter.questionToken ? " (optional)" : ""}`.trim()),
    returns: textOf(node.type),
    fixed: [canonical.parameters.join(","), `${hasModifier(node, ts.SyntaxKind.AsyncKeyword) ? "async" : "sync"}${node.asteriskToken ? " generator" : ""}`].join(":"),
    generics: node.typeParameters?.map(textOf).join(", ") ?? "",
    owner,
    ownerScope: owner && container ? path : "",
  };
  const signature = signatureText(shape);
  return {
    name: placement.name,
    path,
    startLine: lineOf(source, start),
    endLine: lineOf(source, end),
    start,
    end,
    exported: placement.access === "public" && !placement.nested,
    access: placement.access,
    container,
    nested: placement.nested,
    language,
    parameterCount: node.parameters.length,
    signature,
    shape,
    fingerprint: fingerprintOf(signature, canonical.structure),
    bodyFingerprint: fingerprintOf("", canonical.structure),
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

type ClassMember = ts.MethodDeclaration | ts.PropertyDeclaration;

function methodName(node: ClassMember): string | undefined {
  return ts.isComputedPropertyName(node.name) ? undefined : node.name.text;
}

function methodAccess(node: ClassMember, exportedNames: Set<string>): Access {
  if (hasModifier(node, ts.SyntaxKind.PrivateKeyword) || hasModifier(node, ts.SyntaxKind.ProtectedKeyword) || ts.isPrivateIdentifier(node.name)) return "class";
  if (!ts.isClassDeclaration(node.parent)) return "file";
  const exported = hasModifier(node.parent, ts.SyntaxKind.ExportKeyword) || (ts.isSourceFile(node.parent.parent) && exportedNames.has(node.parent.name?.text ?? ""));
  return exported ? "public" : "file";
}

function isFunctionValue(node: ts.Node | undefined): node is ts.ArrowFunction | ts.FunctionExpression {
  return node !== undefined && (ts.isArrowFunction(node) || ts.isFunctionExpression(node));
}

/** Explains why a function is not compared, or returns nothing when it is not one the reader leaves out. */
function skipReason(node: ts.Node): { name: string; reason: string } | undefined {
  const nameOf = (name: ts.PropertyName): string => ts.isComputedPropertyName(name) ? "[computed]" : name.text;
  if (ts.isConstructorDeclaration(node) && node.body) return { name: "constructor", reason: "constructor" };
  if (ts.isAccessor(node) && node.body) return { name: nameOf(node.name), reason: "getter or setter" };
  if ((ts.isMethodDeclaration(node) ? node.body : ts.isPropertyDeclaration(node) && isFunctionValue(node.initializer)) && ts.isComputedPropertyName((node as ClassMember).name)) return { name: "[computed]", reason: "computed name" };
  if (ts.isPropertyAssignment(node) && isFunctionValue(node.initializer)) return { name: nameOf(node.name), reason: "function stored in an object" };
  if (ts.isExportAssignment(node) && isFunctionValue(node.expression)) return { name: "default", reason: "function without a name" };
  if (ts.isFunctionDeclaration(node) && node.body && !node.name) return { name: "default", reason: "function without a name" };
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isCallExpression(node.initializer) && node.initializer.arguments.some(isFunctionValue)) {
    return { name: node.name.text, reason: "function passed through another call" };
  }
  return undefined;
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
  const skipped: SkippedFunction[] = [];
  const add = (node: FunctionNode, name: string, access: Access, nested: boolean): void => {
    const found = makeFunction(source, path, node, { name, access, nested }, language);
    if (found) functions.push(found);
  };
  const visit = (node: ts.Node, nested: boolean): void => {
    const topLevelAccess = (statement: ts.Node, name: string): Access => hasModifier(statement, ts.SyntaxKind.ExportKeyword) || (ts.isSourceFile(statement.parent) && exportedNames.has(name)) ? "public" : "file";
    // A function inside another function is compared as part of it.
    const skip = nested ? undefined : skipReason(node);
    if (skip) skipped.push({ ...skip, startLine: lineOf(source, node.getStart(source)), endLine: lineOf(source, node.end) });
    else if (ts.isFunctionDeclaration(node) && node.name) add(node, node.name.text, topLevelAccess(node, node.name.text), nested);
    else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && isFunctionValue(node.initializer)) add(node.initializer, node.name.text, topLevelAccess(node.parent.parent, node.name.text), nested);
    else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(node.left) && isCommonJsExports(node.left.expression) && isFunctionValue(node.right)) add(node.right, node.left.name.text, "public", nested);
    else if (ts.isMethodDeclaration(node)) {
      const name = methodName(node);
      if (name) add(node, name, methodAccess(node, exportedNames), nested || !ts.isClassLike(node.parent));
    }
    else if (ts.isPropertyDeclaration(node) && isFunctionValue(node.initializer)) {
      const name = methodName(node);
      if (name) add(node.initializer, name, methodAccess(node, exportedNames), nested);
    }
    const inside = nested || (ts.isFunctionLike(node) && "body" in node);
    ts.forEachChild(node, (child) => visit(child, inside));
  };
  visit(source, false);
  return { functions, skipped, diagnostics };
}
