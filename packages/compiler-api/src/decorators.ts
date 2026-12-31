import type { PluginContext } from './contract.js';
import { ts } from './ts.js';
import { resolveAlias, unwrapExpression, valueSymbolAt } from './symbols.js';

/** The slice of the plugin context that literal evaluation needs. */
export type LiteralContext = Pick<PluginContext, 'checker' | 'info'>;

export interface DecoratorInfo {
  name: string;
  args: readonly ts.Expression[];
  node: ts.Decorator;
}

/** The name an identifier or a member access ends in: `Get` of `Get`, `register` of `DI.register`. */
export function calleeName(expr: ts.Expression): string | undefined {
  if (ts.isIdentifier(expr)) return expr.text;
  return ts.isPropertyAccessExpression(expr) ? expr.name.text : undefined;
}

export function decoratorsOf(node: ts.HasDecorators): DecoratorInfo[] {
  return (ts.getDecorators(node) ?? []).map((decorator) => {
    const expr = decorator.expression;
    if (ts.isCallExpression(expr)) return { name: calleeName(expr.expression) ?? expr.expression.getText(), args: expr.arguments, node: decorator };
    return { name: calleeName(expr) ?? expr.getText(), args: [], node: decorator };
  });
}

export function isArrayOfType(expr: ts.Expression | undefined): boolean {
  return (
    !!expr &&
    ts.isCallExpression(expr) &&
    ts.isPropertyAccessExpression(expr.expression) &&
    ts.isIdentifier(expr.expression.expression) &&
    expr.expression.expression.text === 'Array' &&
    expr.expression.name.text === 'ofType'
  );
}

export function identifierName(expr: ts.Expression | undefined): string | undefined {
  if (!expr) return undefined;
  if (isArrayOfType(expr)) return identifierName((expr as ts.CallExpression).arguments[0]);
  return calleeName(expr);
}

/** The text of a property name; a computed name is its source text. */
export function propertyNameText(name: ts.PropertyName): string {
  return ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name) ? name.text : name.getText();
}

function propertyKey(name: ts.PropertyName, ctx: LiteralContext): string | undefined {
  if (!ts.isComputedPropertyName(name)) return propertyNameText(name);
  const key = literalValue(name.expression, ctx);
  return typeof key === 'string' || typeof key === 'number' ? String(key) : undefined;
}

/** The initializer of `name` in an object literal; shorthand, spread and method members are not read. */
export function propertyInitializer(object: ts.Expression | undefined, name: string): ts.Expression | undefined {
  if (object === undefined || !ts.isObjectLiteralExpression(object)) return undefined;
  return object.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && propertyNameText(p.name) === name)?.initializer;
}

function objectLiteralValue(expr: ts.ObjectLiteralExpression, ctx: LiteralContext): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const p of expr.properties) {
    if (ts.isPropertyAssignment(p)) {
      const key = propertyKey(p.name, ctx);
      if (key !== undefined) out[key] = literalValue(p.initializer, ctx);
    } else if (ts.isShorthandPropertyAssignment(p)) out[p.name.text] = literalValue(p.name, ctx);
    else if (ts.isSpreadAssignment(p)) Object.assign(out, literalValue(p.expression, ctx) ?? {});
    else ctx.info('CMP001', `non-literal object member: ${p.getText()}`, p);
  }
  return out;
}

function primitiveValue(expr: ts.Expression): { value: unknown } | undefined {
  if (ts.isStringLiteralLike(expr)) return { value: expr.text };
  if (ts.isNumericLiteral(expr)) return { value: Number(expr.text) };
  if (expr.kind === ts.SyntaxKind.TrueKeyword) return { value: true };
  if (expr.kind === ts.SyntaxKind.FalseKeyword) return { value: false };
  if (expr.kind === ts.SyntaxKind.NullKeyword) return { value: null };
  if (ts.isPrefixUnaryExpression(expr) && expr.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(expr.operand)) {
    return { value: -Number(expr.operand.text) };
  }
  return undefined;
}

/** The initializer of the `const` `symbol` names, through an import alias: a `let` or `var` may be reassigned before the value is read. */
export function initializerOf(symbol: ts.Symbol | undefined, ctx: LiteralContext): ts.Expression | undefined {
  const decl = resolveAlias(ctx.checker, symbol)?.valueDeclaration;
  return decl && ts.isVariableDeclaration(decl) && ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const ? decl.initializer : undefined;
}

/** The string a constant without an initializer to read (declared in a `.d.ts`, or a member of an object) holds by its type. */
function declaredString(expr: ts.Expression, symbol: ts.Symbol, decl: ts.Declaration, ctx: LiteralContext): { value: string } | undefined {
  const variable = ts.isIdentifier(expr) || ts.isVariableDeclaration(decl);
  if (variable && !(ts.getCombinedNodeFlags(decl) & ts.NodeFlags.Const)) return undefined;
  const type = ctx.checker.getTypeOfSymbol(symbol);
  return type.isStringLiteral() ? { value: type.value } : undefined;
}

function boundValue(expr: ts.Identifier | ts.PropertyAccessExpression, ctx: LiteralContext): { value: unknown } | undefined {
  const symbol = resolveAlias(ctx.checker, ts.isIdentifier(expr) ? valueSymbolAt(ctx.checker, expr) : ctx.checker.getSymbolAtLocation(expr.name));
  const decl = symbol?.valueDeclaration;
  if (!symbol || !decl) return undefined;
  if (ts.isClassDeclaration(decl)) return { value: decl.name?.text };
  if (ts.isEnumMember(decl)) return { value: ctx.checker.getConstantValue(decl) };
  const initializer = initializerOf(symbol, ctx);
  return initializer ? { value: literalValue(initializer, ctx) } : declaredString(expr, symbol, decl, ctx);
}

function arrayLiteralValue(expr: ts.ArrayLiteralExpression, ctx: LiteralContext): unknown[] {
  return expr.elements.flatMap((element) => {
    if (!ts.isSpreadElement(element)) return [literalValue(element, ctx)];
    const spread = literalValue(element.expression, ctx);
    if (Array.isArray(spread)) return spread as unknown[];
    ctx.info('CMP001', `non-literal array member: ${element.getText()}`, element);
    return [undefined];
  });
}

/** The expression whose value `expr` has: a wrapper that leaves it unchanged, or `Object.freeze`, which schema constants use. */
function transparentOperand(expr: ts.Expression): ts.Expression | undefined {
  const inner = unwrapExpression(expr);
  if (inner !== expr) return inner;
  return ts.isCallExpression(expr) && expr.expression.getText() === 'Object.freeze' ? expr.arguments[0] : undefined;
}

export function literalValue(expr: ts.Expression | undefined, ctx: LiteralContext): unknown {
  if (!expr) return undefined;
  const primitive = primitiveValue(expr);
  if (primitive) return primitive.value;
  const operand = transparentOperand(expr);
  if (operand) return literalValue(operand, ctx);
  if (ts.isArrayLiteralExpression(expr)) return arrayLiteralValue(expr, ctx);
  if (ts.isObjectLiteralExpression(expr)) return objectLiteralValue(expr, ctx);
  if (ts.isIdentifier(expr) || ts.isPropertyAccessExpression(expr)) {
    const bound = boundValue(expr, ctx);
    if (bound) return bound.value;
  }
  ctx.info('CMP001', `non-literal decorator argument: ${expr.getText()}`, expr);
  return undefined;
}
