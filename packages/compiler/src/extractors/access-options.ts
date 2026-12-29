import { ts } from '@spinajs/compiler-api';
import type { SourceRef } from '@spinajs/manifest';
import type { ExtractorContext } from '../context.js';
import { identifierName, literalValue, propertyInitializer, type DecoratorInfo } from '../decorators.js';
import { classSymbolOf, modelIdOf } from './access-resources.js';
import { declaredDecorator } from './decorator-origin.js';
import { constantValueOf, memberOf } from './object-literals.js';
import { arrayLiteralOf, AUTHZ_HTTP, HTTP_SOCKET } from './policies.js';
import { classChain, ownMethodOf } from '../symbols.js';

/** What an access ref of an entry point carries after its permissions. */
export interface AccessOptions {
  allowAnonymous?: true;
  resource?: { type: string } | { model: string };
  /** `@SocketAccess(…, { unfilteredInput })`: why the payload skips the input field filter. */
  unfilteredInput?: string;
}

// The argument that names the resource type, per extractor of authz-http and http-socket.
const TYPED_EXTRACTORS: Readonly<Record<string, number>> = { fromParam: 1, fromBody: 1, fromQuery: 1, fromPayload: 1, typedExtractor: 0 };

const ACCESS_PACKAGES = { Access: AUTHZ_HTTP, SocketAccess: HTTP_SOCKET } as const;
type AccessDecorator = keyof typeof ACCESS_PACKAGES;

const accessDecoratorOn = (node: ts.HasDecorators, name: AccessDecorator, ctx: ExtractorContext): DecoratorInfo | undefined => declaredDecorator(node, ACCESS_PACKAGES[name], [name], ctx)?.decorator;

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

/** `allowAnonymous` of `@SocketAccess`: one the build cannot read may open the entry, so the record says it is open. */
function socketAllowAnonymousOf(options: ts.Expression, ctx: ExtractorContext): boolean {
  const read = memberOf(options, 'allowAnonymous', { checker: ctx.checker, info: () => undefined });
  if (!read.set) return false;
  const constant = read.value ? constantValueOf(read.value, ctx) : undefined;
  if (constant && (typeof constant.value === 'boolean' || constant.value === null)) return constant.value === true;
  ctx.info('CMP001', `the allowAnonymous option of @SocketAccess cannot be read (${(read.value ?? options).getText()}): recorded as letting unauthenticated callers reach the engine`, options);
  return true;
}

function socketResourceOf(options: ts.Expression, ctx: ExtractorContext): AccessOptions['resource'] {
  const read = memberOf(options, 'resource', { checker: ctx.checker, info: () => undefined });
  if (!read.set) return undefined;
  const resource = read.value ? extractorOf(read.value, ctx) : undefined;
  if (!resource) ctx.info('CMP001', `the resource option of @SocketAccess cannot be read (${(read.value ?? options).getText()}): AUTHZ007 does not check it`, options);
  return resource;
}

function socketOptionsOf(options: ts.Expression, ctx: ExtractorContext): AccessOptions {
  const unfilteredInput = socketUnfilteredInputOf(options, ctx);
  const resource = socketResourceOf(options, ctx);
  return { ...(socketAllowAnonymousOf(options, ctx) ? { allowAnonymous: true as const } : {}), ...(resource ? { resource } : {}), ...(unfilteredInput !== undefined ? { unfilteredInput } : {}) };
}

/**
 * The options argument, through a spread of an array constant. A spread the build cannot follow stands for the options:
 * it reads as options that may set every member, so the entry is recorded open and skipping the input filter.
 */
function optionsArgOf(decorator: DecoratorInfo, ctx: ExtractorContext): ts.Expression | undefined {
  const args = decorator.args.flatMap((a): readonly ts.Expression[] => (ts.isSpreadElement(a) ? (arrayLiteralOf(a.expression, ctx)?.elements ?? [a]) : [a]));
  return args.find(ts.isSpreadElement) ?? args[1];
}

/** The `resource` extractor and `allowAnonymous` of the `@Access` or `@SocketAccess` on `node`, and the `unfilteredInput` of `@SocketAccess`. */
export function accessOptionsOf(node: ts.HasDecorators | undefined, ctx: ExtractorContext, name: AccessDecorator): AccessOptions {
  const decorator = node && accessDecoratorOn(node, name, ctx);
  const options = decorator && optionsArgOf(decorator, ctx);
  if (!decorator || !options) return {};
  if (name === 'SocketAccess') return socketOptionsOf(options, ctx);
  const read = memberOf(options, 'resource', { checker: ctx.checker, info: () => undefined });
  const resource = read.set && read.value ? extractorOf(read.value, ctx) : undefined;
  const anonymous = propertyInitializer(options, 'allowAnonymous')?.kind === ts.SyntaxKind.TrueKeyword;
  return { ...(anonymous ? { allowAnonymous: true as const } : {}), ...(resource ? { resource } : {}) };
}

/** The class-level options as the runtime inherits them: the nearest class of the chain that declares `@Access` or `@SocketAccess`. */
export function classAccessOptionsOf(cls: ts.ClassDeclaration | undefined, ctx: ExtractorContext, name: AccessDecorator): AccessOptions {
  return accessOptionsOf(classChain(ctx.checker, cls).find((decl) => accessDecoratorOn(decl, name, ctx)), ctx, name);
}

/** The method `name` a class has, its own or inherited. */
export function methodOf(cls: ts.ClassDeclaration | undefined, name: string | undefined, ctx: ExtractorContext): ts.MethodDeclaration | undefined {
  const symbol = cls?.name && name ? ctx.checker.getSymbolAtLocation(cls.name) : undefined;
  const decl = symbol && name ? ctx.checker.getDeclaredTypeOfSymbol(symbol).getProperty(name)?.valueDeclaration : undefined;
  return decl && ts.isMethodDeclaration(decl) ? decl : undefined;
}

function unfilteredReasonOn(node: ts.HasDecorators | undefined, ctx: ExtractorContext): string | undefined {
  return node && unfilteredReasonOf(declaredDecorator(node, AUTHZ_HTTP, ['UnfilteredInput'], ctx)?.decorator.args[0], ctx);
}

/**
 * `@UnfilteredInput(reason)` of the route, else of the nearest class of the chain that has one (authz-http access/descriptor.ts).
 * A subclass's descriptor starts as a copy of its base's, so a reason on the method in any class of the chain is the route's,
 * also when the subclass overrides the method, and it beats every class-level one.
 */
export function unfilteredInputOf(method: ts.MethodDeclaration | undefined, cls: ts.ClassDeclaration | undefined, ctx: ExtractorContext): string | undefined {
  const chain = classChain(ctx.checker, cls);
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
