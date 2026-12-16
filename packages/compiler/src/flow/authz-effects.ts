import { ts } from '@spinajs/compiler-api';
import type { MarkerReader } from '@spinajs/compiler-api';
import { isAsyncIterable, isAwaitable } from '../type-shapes.js';
import type { EdgeVia } from './call-graph.js';
import { modelShape } from './query-values.js';

/** What a builder does when it runs; `other` is a static model member that neither returns a builder nor rows (an insert, a count). */
export type BuilderKind = 'select' | 'update' | 'delete' | 'other';
export type EffectScope = 'accessible' | 'unscoped' | 'system' | 'none';
export interface PathStep {
  readonly name: string;
  readonly node: ts.Node;
  readonly via: EdgeVia;
}
export interface AuthzEffect {
  readonly kind: 'read-many' | 'read-one' | 'update' | 'delete' | 'other';
  readonly model: string;
  readonly scoped: EffectScope;
  readonly reason?: string;
  /** The tenant scope the statement runs in; absent when the code shows none. */
  readonly tenancy?: TenantScopeKind;
  readonly site: ts.Node;
  readonly path: readonly PathStep[];
}
export interface SystemRun {
  readonly site: ts.CallExpression;
  readonly reason?: string;
  readonly path: readonly PathStep[];
}
/** An `.acrossTenants(reason)` or `runAcrossTenants(reason, fn)` call: the code leaves the tenant scope there. */
export interface EscapeRun {
  readonly site: ts.CallExpression;
  readonly path: readonly PathStep[];
}
/** A kind and model a builder may be: one of a union type, of a choice or of a call with several targets. */
export interface BuilderVariant {
  readonly kind: BuilderKind;
  readonly model: string;
}
export interface ReturnedBuilder {
  readonly kind: BuilderKind;
  readonly model: string;
  readonly scoped: { readonly accessible: boolean; readonly unscoped: boolean };
  readonly param?: number;
  /** Every kind and model the builder may be, when it may be more than one. */
  readonly variants?: readonly BuilderVariant[];
  /** The builder runs across tenants (`.acrossTenants(reason)`). */
  readonly acrossTenants?: boolean;
}

export interface FunctionSummary {
  readonly effects: readonly AuthzEffect[];
  readonly systemRuns: readonly SystemRun[];
  /** The escapes across tenants the function reaches; absent when there are none. */
  readonly escapes?: readonly EscapeRun[];
  /** A builder the function hands back unexecuted (only a function that is not async can); `param` when it came in as that parameter. */
  readonly returns?: ReturnedBuilder;
  /** Parameter index to the kind of builder the function executes from it without scoping it. */
  readonly executes: ReadonlyMap<number, BuilderKind>;
}

type QueryKind = Exclude<BuilderKind, 'other'>;
/** The `@spinajs query` values the pass follows. */
const FOLLOWED: ReadonlySet<string> = new Set(['select', 'update', 'delete']);
const isFollowed = (value: string): value is QueryKind => FOLLOWED.has(value);

const isUntyped = (t: ts.Type): boolean => (t.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0;

/** `type` without `null`/`undefined`, an open type as its constraint, and unions and intersections as their members. */
function partsOf(checker: ts.TypeChecker, type: ts.Type, seen = new Set<ts.Type>()): ts.Type[] {
  if (seen.has(type)) return [];
  seen.add(type);
  // Open: a type parameter, and a conditional or indexed type over one (`StrictAliasNarrowed<B, …>` inside a generic function).
  if ((type.flags & ts.TypeFlags.Instantiable) !== 0) {
    const constraint = checker.getBaseConstraintOfType(type);
    return constraint === undefined || constraint === type ? [] : partsOf(checker, constraint, seen);
  }
  // A type parameter comes back as `T & {}`, so its members go through this function again.
  const value = checker.getNonNullableType(type);
  if (value.isUnionOrIntersection()) return value.types.flatMap((t) => partsOf(checker, t, seen));
  return value === type ? [value] : partsOf(checker, value, seen);
}

/**
 * The kind `part` is marked with and the type arguments `part` gives the marked builder. The ORM authorizes no
 * insert, so an insert builder is not followed.
 */
function markedQuery(markers: MarkerReader, part: ts.Type): { kind: QueryKind; typeArguments: readonly ts.Type[] } | undefined {
  const marked = markers.markedType(part, 'query');
  if (marked === undefined || marked.value === 'insert') return undefined;
  // Reading an unknown value as `other` would hide every query of that builder.
  if (!isFollowed(marked.value)) {
    const file = marked.declaration.getSourceFile();
    const { line } = file.getLineAndCharacterOfPosition(marked.declaration.getStart());
    throw new Error(`${file.fileName}:${line + 1}: @spinajs query: unknown value '${marked.value}' (expected select, update, delete or insert)`);
  }
  return { kind: marked.value, typeArguments: marked.typeArguments };
}

const modelOf = (checker: ts.TypeChecker, argument: ts.Type | undefined): string | undefined =>
  argument === undefined ? undefined : modelShape(checker, argument)?.model;

/**
 * Every builder `type` is or may be (`Builder & T['_queryScopes']`, `Builder | undefined`, `B extends Builder`, the
 * builder members of a union, a subclass of one), with the model of its type argument.
 */
export function buildersOf(markers: MarkerReader, type: ts.Type): Array<{ kind: BuilderKind; model: string | undefined }> {
  const out: Array<{ kind: BuilderKind; model: string | undefined }> = [];
  for (const part of partsOf(markers.checker, type)) {
    const query = markedQuery(markers, part);
    if (query === undefined) continue;
    // A composed base argument (`T[]`) is not mapped, so it names no model.
    const model = modelOf(markers.checker, query.typeArguments[0]);
    if (!out.some((b) => b.kind === query.kind && b.model === model)) out.push({ kind: query.kind, model });
  }
  return out;
}

/** The first builder `type` may be; `buildersOf` gives them all. */
export function builderOf(markers: MarkerReader, type: ts.Type): { kind: BuilderKind; model: string | undefined } | undefined {
  return buildersOf(markers, type).at(0);
}

/**
 * What a static model member starts, read from what it returns: a builder gives its kind, a promise of rows is a
 * select, anything else (an insert, a count, an existence test) is `other`.
 */
export function staticKind(markers: MarkerReader, call: ts.CallExpression): BuilderKind {
  const { checker } = markers;
  const type = checker.getTypeAtLocation(call);
  const builder = builderOf(markers, type);
  if (builder !== undefined) return builder.kind;
  const awaited = checker.getAwaitedType(type);
  return awaited !== undefined && modelShape(checker, awaited) !== undefined ? 'select' : 'other';
}

/**
 * A call on a traced builder ran the query when its result says nothing (no part, as an unconstrained type parameter),
 * or any part is untyped, or is no followed builder and can be awaited or iterated asynchronously.
 */
export function runsQuery(markers: MarkerReader, call: ts.CallExpression): boolean {
  const { checker } = markers;
  const result = checker.getTypeAtLocation(call);
  const parts = partsOf(checker, result);
  return isUntyped(result) || parts.length === 0 || parts.some((part) => isUntyped(part) || (markedQuery(markers, part) === undefined && (isAwaitable(checker, part) || isAsyncIterable(checker, part))));
}

/** `x.runAs(SYSTEM, reason, fn)`: the member called is marked `@spinajs run-as` and its principal `@spinajs system-principal`. */
export function isSystemRunAs(call: ts.CallExpression, markers: MarkerReader): boolean {
  const { checker } = markers;
  if (call.arguments.length < 3 || markers.declaration(checker.getResolvedSignature(call)?.getDeclaration(), 'run-as') === undefined) return false;
  const first = call.arguments[0];
  return markers.symbol(checker.getSymbolAtLocation(ts.isPropertyAccessExpression(first) ? first.name : first), 'system-principal') !== undefined;
}

/** The tenant scope code runs in: one tenant, or across tenants. */
export type TenantScopeKind = 'tenant' | 'all';

/** `@spinajs tenant-run <tenant|all>` on the function called: the callbacks it is handed run in that scope. */
export function tenantRunOf(call: ts.CallExpression, markers: MarkerReader): TenantScopeKind | undefined {
  const value = markers.declaration(markers.checker.getResolvedSignature(call)?.getDeclaration(), 'tenant-run');
  return value === 'tenant' || value === 'all' ? value : undefined;
}

/** A string literal or a template without substitutions, when it is not blank. */
export function literalReason(expr: ts.Expression | undefined): string | undefined {
  return expr !== undefined && (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) && expr.text.trim() !== '' ? expr.text : undefined;
}

const place = (node: ts.Node): string => `${node.getSourceFile().fileName}:${node.pos}`;

/** What makes two effects the same one: its query site, kind, model and scopes. The path is not part of it. */
export const effectKey = (e: AuthzEffect): string => `${place(e.site)}:${e.kind}:${e.model}:${e.scoped}:${e.reason ?? ''}${e.tenancy === undefined ? '' : `:${e.tenancy}`}`;
export const runKey = (r: SystemRun): string => `${place(r.site)}:${r.reason ?? ''}`;
export const escapeKey = (r: EscapeRun): string => place(r.site);
