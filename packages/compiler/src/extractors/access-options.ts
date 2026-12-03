import ts from 'typescript';
import type { SourceRef } from '@spinajs/manifest';
import type { ExtractorContext } from '../context.js';
import { findDecorator, identifierName, literalValue } from '../decorators.js';
import { baseClassOf } from '../schema/framework-members.js';
import { classSymbolOf, modelIdOf } from './access-resources.js';
import { declaredDecorator } from './decorator-origin.js';
import { memberOf } from './object-literals.js';

/** What an access ref of an entry point carries after its permissions. */
export interface AccessOptions {
  allowAnonymous?: true;
  resource?: { type: string } | { model: string };
  /** `@SocketAccess(…, { unfilteredInput })`: why the payload skips the input field filter. */
  unfilteredInput?: string;
}

// The argument that names the resource type, per extractor of authz-http and http-socket.
const TYPED_EXTRACTORS: Readonly<Record<string, number>> = { fromParam: 1, fromBody: 1, fromQuery: 1, fromPayload: 1, typedExtractor: 0 };

const ACCESS_DECORATORS = ['Access', 'SocketAccess'];

function extractorOf(expr: ts.Expression, ctx: ExtractorContext): AccessOptions['resource'] {
  if (!ts.isCallExpression(expr)) return undefined;
  const name = identifierName(expr.expression);
  if (name === 'fromModel') {
    const model = expr.arguments[0] && classSymbolOf(expr.arguments[0], ctx.checker);
    return model ? { model: modelIdOf(model, ctx) } : undefined;
  }
  const at = name === undefined ? undefined : TYPED_EXTRACTORS[name];
  const type = at === undefined ? undefined : expr.arguments[at];
  return type && ts.isStringLiteralLike(type) ? { type: type.text } : undefined;
}

const propertyOf = (options: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined =>
  options.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText() === name)?.initializer;

/** A reason the extractor cannot read still skips the filter at run time, so its source text stands in for it. */
function unfilteredReasonOf(expr: ts.Expression | undefined, ctx: ExtractorContext): string | undefined {
  if (!expr) return undefined;
  const reason = literalValue(expr, ctx);
  if (typeof reason !== 'string') return expr.getText();
  // The decorator throws on an empty reason when the module loads, so an empty one never runs.
  return reason.trim() === '' ? undefined : reason;
}

/** Options the build cannot follow may set the reason, so their source text stands in for it, as for a reason it cannot read. */
function socketUnfilteredInputOf(options: ts.Expression, ctx: ExtractorContext): string | undefined {
  const read = memberOf(options, 'unfilteredInput', { checker: ctx.checker, info: () => undefined });
  if (!read.set) return undefined;
  if (read.value) return unfilteredReasonOf(read.value, ctx);
  ctx.info('CMP001', `the unfilteredInput option of @SocketAccess cannot be read (${options.getText()}): recorded as skipping the input field filter, with this text as the reason`, options);
  return options.getText();
}

/** The literal `resource` extractor and `allowAnonymous` of the `@Access` / `@SocketAccess` on `node`, and the `unfilteredInput` of `@SocketAccess`. */
export function accessOptionsOf(node: ts.HasDecorators | undefined, ctx: ExtractorContext): AccessOptions {
  const decorator = node && findDecorator(node, ...ACCESS_DECORATORS);
  const options = decorator?.args[1];
  if (!decorator || !options) return {};
  const unfilteredInput = decorator.name === 'SocketAccess' ? socketUnfilteredInputOf(options, ctx) : undefined;
  const unfiltered = unfilteredInput !== undefined ? { unfilteredInput } : {};
  if (!ts.isObjectLiteralExpression(options)) return unfiltered;
  const resourceExpr = propertyOf(options, 'resource');
  const resource = resourceExpr && extractorOf(resourceExpr, ctx);
  const anonymous = propertyOf(options, 'allowAnonymous')?.kind === ts.SyntaxKind.TrueKeyword;
  return { ...(anonymous ? { allowAnonymous: true as const } : {}), ...(resource ? { resource } : {}), ...unfiltered };
}

/** The class-level options as the runtime inherits them: the nearest class of the chain that declares `@Access` / `@SocketAccess`. */
export function classAccessOptionsOf(cls: ts.ClassDeclaration | undefined, ctx: ExtractorContext): AccessOptions {
  const symbol = cls?.name && ctx.checker.getSymbolAtLocation(cls.name);
  let current: ts.Type | undefined = symbol ? ctx.checker.getDeclaredTypeOfSymbol(symbol) : undefined;
  for (let hops = 0; current && hops < 32; hops++) {
    const decl = current.getSymbol()?.declarations?.find(ts.isClassDeclaration);
    if (decl && findDecorator(decl, ...ACCESS_DECORATORS)) return accessOptionsOf(decl, ctx);
    current = baseClassOf(ctx.checker, current);
  }
  return {};
}

/** The method `name` a class has, its own or inherited. */
export function methodOf(cls: ts.ClassDeclaration | undefined, name: string | undefined, ctx: ExtractorContext): ts.MethodDeclaration | undefined {
  const symbol = cls?.name && name ? ctx.checker.getSymbolAtLocation(cls.name) : undefined;
  const decl = symbol && name ? ctx.checker.getDeclaredTypeOfSymbol(symbol).getProperty(name)?.valueDeclaration : undefined;
  return decl && ts.isMethodDeclaration(decl) ? decl : undefined;
}

const AUTHZ_HTTP = '@spinajs/authz-http';

function unfilteredReasonOn(node: ts.HasDecorators | undefined, ctx: ExtractorContext): string | undefined {
  return node && unfilteredReasonOf(declaredDecorator(node, AUTHZ_HTTP, ['UnfilteredInput'], ctx)?.decorator.args[0], ctx);
}

function classChainOf(cls: ts.ClassDeclaration | undefined, ctx: ExtractorContext): ts.ClassDeclaration[] {
  const chain: ts.ClassDeclaration[] = [];
  const symbol = cls?.name && ctx.checker.getSymbolAtLocation(cls.name);
  let current: ts.Type | undefined = symbol ? ctx.checker.getDeclaredTypeOfSymbol(symbol) : undefined;
  for (let hops = 0; current && hops < 32; hops++) {
    const decl = current.getSymbol()?.declarations?.find(ts.isClassDeclaration);
    if (decl) chain.push(decl);
    current = baseClassOf(ctx.checker, current);
  }
  return chain;
}

const ownMethodOf = (cls: ts.ClassDeclaration, name: string): ts.MethodDeclaration | undefined =>
  cls.members.find((m): m is ts.MethodDeclaration => ts.isMethodDeclaration(m) && ts.isIdentifier(m.name) && m.name.text === name);

/**
 * `@UnfilteredInput(reason)` of the route, else of the nearest class of the chain that has one (authz-http access/descriptor.ts).
 * A subclass's descriptor starts as a copy of its base's, so a reason on the method in any class of the chain is the route's,
 * also when the subclass overrides the method, and it beats every class-level one.
 */
export function unfilteredInputOf(method: ts.MethodDeclaration | undefined, cls: ts.ClassDeclaration | undefined, ctx: ExtractorContext): string | undefined {
  const chain = classChainOf(cls, ctx);
  const name = method && ts.isIdentifier(method.name) ? method.name.text : undefined;
  for (const node of [method, ...chain.map((c) => (name ? ownMethodOf(c, name) : undefined)), ...chain]) {
    const reason = unfilteredReasonOn(node, ctx);
    if (reason !== undefined) return reason;
  }
  return undefined;
}

/** The package's class declarations by the source the extractors record for an entry. */
export function classesBySource(files: readonly ts.SourceFile[], ctx: ExtractorContext, key: (s: SourceRef) => string): Map<string, ts.ClassDeclaration> {
  const out = new Map<string, ts.ClassDeclaration>();
  const visit = (node: ts.Node): void => {
    if (ts.isClassDeclaration(node)) out.set(key(ctx.sourceRef(node)), node);
    ts.forEachChild(node, visit);
  };
  files.forEach(visit);
  return out;
}
