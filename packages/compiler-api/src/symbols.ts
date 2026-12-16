import { ts } from './ts.js';

/** The symbol an import or re-export alias stands for; any other symbol as it is. */
export function resolveAlias(checker: ts.TypeChecker, symbol: ts.Symbol): ts.Symbol;
export function resolveAlias(checker: ts.TypeChecker, symbol: ts.Symbol | undefined): ts.Symbol | undefined;
export function resolveAlias(checker: ts.TypeChecker, symbol: ts.Symbol | undefined): ts.Symbol | undefined {
  return symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(symbol) : symbol;
}

/** The symbol of the value an identifier reads; for the name of a shorthand property (`{ schema }`) the checker gives the property, not the variable. */
export function valueSymbolAt(checker: ts.TypeChecker, node: ts.Identifier): ts.Symbol | undefined {
  const parent = node.parent;
  return parent && ts.isShorthandPropertyAssignment(parent) && parent.name === node ? checker.getShorthandAssignmentValueSymbol(parent) : checker.getSymbolAtLocation(node);
}

/** `expr` without the wrappers that leave its value unchanged: parentheses, `as`, `satisfies`, `!` and `<T>`. */
export function unwrapExpression(expr: ts.Expression): ts.Expression {
  let current = expr;
  while (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isSatisfiesExpression(current) || ts.isNonNullExpression(current) || ts.isTypeAssertionExpression(current)) {
    current = current.expression;
  }
  return current;
}

const hasExtendsClause = (symbol: ts.Symbol): boolean =>
  (symbol.declarations ?? []).some((d) => ts.isClassLike(d) && (d.heritageClauses ?? []).some((h) => h.token === ts.SyntaxKind.ExtendsKeyword));

/** Every declared base type of `type`, nearest first, at any depth. `type` itself is not in the list. */
export function baseChain(checker: ts.TypeChecker, type: ts.Type): ts.Type[] {
  const seen = new Set<ts.Type>();
  const walk = (current: ts.Type): ts.Type[] => {
    const symbol = current.getSymbol();
    if (seen.has(current) || symbol === undefined || (symbol.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface)) === 0) return [];
    seen.add(current);
    const declared = checker.getDeclaredTypeOfSymbol(symbol);
    if (!declared.isClassOrInterface()) return [];
    // A class's own base comes first; the bases of an interface merged into it are types only, not its prototype chain.
    // Without an extends clause the first base type is the merged interface's, so the class has none.
    const bases = symbol.flags & ts.SymbolFlags.Class ? (hasExtendsClause(symbol) ? checker.getBaseTypes(declared).slice(0, 1) : []) : checker.getBaseTypes(declared);
    return bases.flatMap((base) => [base, ...walk(base)]);
  };
  return walk(type);
}

/** `cls` and the classes it extends, nearest first; a base without a class declaration is left out. */
export function classChain(checker: ts.TypeChecker, cls: ts.ClassDeclaration | undefined): ts.ClassDeclaration[] {
  const symbol = cls?.name && checker.getSymbolAtLocation(cls.name);
  if (!symbol) return [];
  const declared = checker.getDeclaredTypeOfSymbol(symbol);
  return [declared, ...baseChain(checker, declared)].flatMap((t) => t.getSymbol()?.declarations?.find(ts.isClassDeclaration) ?? []);
}

/** The method `name` that `cls` declares itself; an inherited one is not looked up. */
export function ownMethodOf(cls: ts.ClassDeclaration, name: string): ts.MethodDeclaration | undefined {
  return cls.members.find((m): m is ts.MethodDeclaration => ts.isMethodDeclaration(m) && ts.isIdentifier(m.name) && m.name.text === name);
}

/** A comment as LF text: a CRLF checkout of the same source must give the same manifest, and so the same hash. */
export const docText = (text: string): string => text.replace(/\r\n?/g, '\n').trim();
