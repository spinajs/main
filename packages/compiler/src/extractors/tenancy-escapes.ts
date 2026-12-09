import { ts } from '@spinajs/compiler-api';
import type { TenancyEscape } from '@spinajs/manifest';
import type { ExtractorContext } from '../context.js';
import { QueryTracer } from '../flow/query-values.js';
import { isDeclaredIn } from '../schema/framework-members.js';
import { isFunctionOf, programDeclares } from './decorator-origin.js';
import { literalText } from './string-arg.js';
import { TENANCY_ORM } from './tenant-models.js';

export const TENANCY = '@spinajs/tenancy';

/** The key of the across-tenants mark on a builder, until lane qc moved the mark to `query.Context.tenancy`. */
const MARK_KEY = '@spinajs/tenancy-orm:across';

/** The member access of a call to the `acrossTenants` that `@spinajs/tenancy-orm` declares; a method of the same name on another class is none. */
function acrossTenantsAccess(call: ts.CallExpression, checker: ts.TypeChecker): ts.PropertyAccessExpression | undefined {
  const access = call.expression;
  if (!ts.isPropertyAccessExpression(access) || access.name.text !== 'acrossTenants') return undefined;
  const symbol = checker.getSymbolAtLocation(access.name) ?? checker.getTypeAtLocation(access.expression).getProperty('acrossTenants');
  return symbol?.declarations?.some((d) => isDeclaredIn(d, TENANCY_ORM)) ? access : undefined;
}

function escapeOf(call: ts.CallExpression, tracer: () => QueryTracer, ctx: ExtractorContext): TenancyEscape | undefined {
  const reason = literalText(call.arguments[0]);
  const stated = reason === undefined ? {} : { reason };
  const access = acrossTenantsAccess(call, ctx.checker);
  if (access) {
    const model = tracer().traced(access.expression)?.value.model;
    return { kind: 'acrossTenants', ...stated, ...(model ? { model } : {}), source: ctx.sourceRef(access.name) };
  }
  return isFunctionOf(call.expression, 'runAcrossTenants', TENANCY, ctx.checker) ? { kind: 'runAcrossTenants', ...stated, source: ctx.sourceRef(call) } : undefined;
}

/** `Symbol.for('@spinajs/tenancy-orm:across')`, read from the syntax alone, so that a package without the tenancy packages is checked too. */
function isMarkKey(node: ts.Node): boolean {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return false;
  const { expression, name } = node.expression;
  const key = node.arguments.at(0);
  return ts.isIdentifier(expression) && expression.text === 'Symbol' && name.text === 'for' && key !== undefined && ts.isStringLiteralLike(key) && key.text === MARK_KEY;
}

/** The `tenancy` of `x.Context.tenancy = …` when `@spinajs/tenancy-orm` declares that member (lane qc, `BuilderContext`). */
function markAssigned(node: ts.Node, checker: ts.TypeChecker): ts.Node | undefined {
  if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.EqualsToken || !ts.isPropertyAccessExpression(node.left)) return undefined;
  const member = node.left.name;
  if (member.text !== 'tenancy') return undefined;
  return checker.getSymbolAtLocation(member)?.declarations?.some((d) => isDeclaredIn(d, TENANCY_ORM)) === true ? member : undefined;
}

interface Scan {
  /** The program declares a tenancy package, so `.acrossTenants()` and `runAcrossTenants()` can resolve. */
  readonly escapes: boolean;
  /** The package is not `@spinajs/tenancy-orm`, which owns the mark. */
  readonly marks: boolean;
  /** `query.Context.tenancy` can resolve to the member `@spinajs/tenancy-orm` declares. */
  readonly assignedMarks: boolean;
}

function markOf(node: ts.Node, scan: Scan, ctx: ExtractorContext): TenancyEscape | undefined {
  if (!scan.marks) return undefined;
  if (isMarkKey(node)) return { kind: 'mark', source: ctx.sourceRef(node) };
  const member = scan.assignedMarks ? markAssigned(node, ctx.checker) : undefined;
  return member === undefined ? undefined : { kind: 'mark', source: ctx.sourceRef(member) };
}

function escapesInFile(file: ts.SourceFile, ctx: ExtractorContext, scan: Scan): TenancyEscape[] {
  const out: TenancyEscape[] = [];
  let traced: QueryTracer | undefined;
  // Tracing a file costs a type lookup per variable, so it waits for the first builder escape.
  const tracer = (): QueryTracer => (traced ??= new QueryTracer(ctx.checker).run(file));
  const visit = (node: ts.Node): void => {
    const escape = (scan.escapes && ts.isCallExpression(node) ? escapeOf(node, tracer, ctx) : undefined) ?? markOf(node, scan, ctx);
    if (escape) out.push(escape);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return out;
}

/**
 * Every `.acrossTenants(reason)` on a query builder and every `runAcrossTenants(reason, fn)` call of the package, and every
 * write of the across-tenants mark by code outside `@spinajs/tenancy-orm` (`mark`, TEN008), in source order.
 */
export function escapesIn(files: readonly ts.SourceFile[], ctx: ExtractorContext): TenancyEscape[] {
  const ormDeclared = programDeclares(ctx.program, TENANCY_ORM);
  const marks = ctx.packageName !== TENANCY_ORM;
  const scan: Scan = { escapes: ormDeclared || programDeclares(ctx.program, TENANCY), marks, assignedMarks: marks && ormDeclared };
  return scan.escapes || scan.marks ? files.flatMap((file) => escapesInFile(file, ctx, scan)) : [];
}
