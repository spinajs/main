import { AuthzConfigError, SYSTEM, authzStorage, currentPrincipal } from '@spinajs/authz';
import { Injectable } from '@spinajs/di';
import { DeleteQueryBuilder, InStatement, QueryMethod, QueryMiddleware, SelectQueryBuilder, SqlOperator, UpdateQueryBuilder, WhereBoolean, WhereQueryStatement, WhereStatement, forQueries } from '@spinajs/orm';
import type { IQueryStatement, QueryBuilder } from '@spinajs/orm';

import { ormLog, storageUnscoped } from '../host.js';
import { AccessListMiddleware } from '../lists/middleware.js';
import { entryOf, nameOf } from '../registry.js';
import type { ResourceEntry } from '../registry.js';
import { confinementOf } from './confinement.js';
import type { Confinement } from './confinement.js';
import { guardMode } from './env.js';

const isScalar = (v: unknown): boolean => typeof v === 'string' || typeof v === 'number' || typeof v === 'bigint';

/** The key column `s` compares with one value, if it does. */
function keyEquality(s: IQueryStatement, entry: ResourceEntry): string | undefined {
  const column = s instanceof WhereStatement || s instanceof InStatement ? s.Column : undefined;
  if (typeof column !== 'string' || !entry.idColumns.includes(column)) return undefined;
  if (s instanceof WhereStatement) return s.Operator === SqlOperator.EQ && isScalar(s.Value) ? column : undefined;
  return s instanceof InStatement && !s.Not && s.Values.length === 1 && isScalar(s.Values[0]) ? column : undefined;
}

/**
 * Each primary-key column bound by exactly one equality, joined by AND. The ORM's scopes (the soft-delete and archive
 * filters createQuery adds, the keyset predicate of a later page) do not count: each is ANDed with the rest and only
 * narrows it. The key a lazy belongsTo populate adds counts like the application's own.
 */
function bindsWholeKey(statements: readonly IQueryStatement[], entry: ResourceEntry): boolean {
  const conditions = statements.filter((s) => s.Scope !== true || keyEquality(s, entry) !== undefined);
  const bound: string[] = [];
  for (const [i, s] of conditions.entries()) {
    // The scopes compile ANDed with these as one group; an OR among these widens it: `id = 7 OR title = ?`.
    if (i > 0 && s.Boolean === WhereBoolean.OR) return false;
    const column = keyEquality(s, entry);
    if (column === undefined) return false;
    bound.push(column);
  }
  // Each key column exactly once: one bound twice and another left out is a list.
  return bound.length === entry.idColumns.length && entry.idColumns.every((c) => bound.includes(c));
}

/**
 * Overview decision 11: one value for each primary-key column (`where(pk, v)`, `get(v)`, `findOrFail([v])`; on a
 * composite key a top-level `where()` per column) is a single-object load, which the route's check-before covers.
 */
export function isSingleObjectLoad(query: SelectQueryBuilder, entry: ResourceEntry): boolean {
  // The recursive part of the query drops the key condition: the load is the row and every descendant.
  if (query.CteRecursive !== undefined) return false;
  return bindsWholeKey(query.Statements, entry);
}

/**
 * The same load after a middleware ahead of the guard moved the caller's statements into one group and ANDed the
 * predicate `confinement` names. Beside the ORM's scopes nothing else may stand next to the group; the group may not
 * be negated, and nothing inside it may be joined by OR.
 */
export function isConfinedSingleObjectLoad(query: SelectQueryBuilder, entry: ResourceEntry, confinement: Confinement | undefined): boolean {
  if (confinement === undefined || query.CteRecursive !== undefined) return false;
  const top = query.Statements.filter((s) => s.Scope !== true);
  if (top.length !== 2) return false;
  const [group, predicate] = top;
  if (!WhereQueryStatement.isGroup(group) || group.Not || !(predicate instanceof WhereStatement) || predicate.Boolean === WhereBoolean.OR) return false;
  if (predicate.Column !== confinement.column || predicate.Operator !== SqlOperator.EQ || predicate.Value !== confinement.value) return false;
  return bindsWholeKey(group.Builder.Statements, entry);
}

// The builder is built through DI and the ORM's statics, so their frames (and native ones such as the
// middleware loop's Array.forEach) sit between this hook and the app. Any orm-* package counts as a
// driver, so a new one needs no change here.
const INTERNAL = /[\\/](di|util|orm(-[a-z0-9]+)?|authz|authz-orm)[\\/](src|lib)[\\/]|node:internal|\(<anonymous>\)$|node_modules[\\/](typescript-mix|lodash)/;

// On an async stack, a query awaited inside Promise.all() and its siblings has the combinator as a frame of its own,
// the same for every call site of the app.
const COMBINATOR = /^at async Promise\.(all|allSettled|any|race) \(index \d+\)$/;

const UNKNOWN_SITE = 'unknown call site';

/** The first stack frame outside the ORM and this package: the app line that built the query. */
export function callSite(stack: string | undefined): string {
  const frames = (stack ?? '').split('\n').slice(1).map((l) => l.trim());
  return frames.find((f) => f.startsWith('at ') && !INTERNAL.test(f) && !COMBINATOR.test(f)) ?? UNKNOWN_SITE;
}

// Between a sync() statement's middleware and the app's call sit the builder, the list and the transaction: as many
// frames as the default limit of 10 holds, so the app's own frame would be cut off.
const SYNC_STACK_FRAMES = 50;

function deepStack(): string | undefined {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = SYNC_STACK_FRAMES;
  try {
    return new Error().stack;
  } finally {
    Error.stackTraceLimit = limit;
  }
}

/** A route's check-before covers a single-object load only when it was unconditional; outside a route nothing decided. */
function routeDecisionCovers(): boolean {
  const decision = authzStorage().getStore()?.AuthzDecision;
  return decision === undefined || decision.residual.op === 'true';
}

/** Marked on the builder, run as SYSTEM, or in a route marked `@Unscoped(reason)`. */
function authorized(query: QueryBuilder): boolean {
  const marks = query.Context.authz;
  if (marks?.accessible !== undefined || marks?.unscoped !== undefined) return true;
  return currentPrincipal() === SYSTEM || storageUnscoped() !== undefined;
}

/** Design §8: reads builders, never changes them. */
// Any model, not only resources: a builder resolves its list when it is made, and the hook's entryOf() at execution also judges a model registered after that.
@Injectable(QueryMiddleware, { when: forQueries({ models: () => true, methods: [QueryMethod.SELECT, QueryMethod.UPDATE, QueryMethod.DELETE] }) })
export class AccessGuardMiddleware extends QueryMiddleware {
  public order = 95;

  private readonly sites = new WeakMap<object, string>();

  afterQueryCreation(query: QueryBuilder): void {
    if (!(query instanceof SelectQueryBuilder) || !entryOf(query.Model)) return;
    // The stack is only worth taking where a warning may need it.
    if (guardMode() === 'warn') this.sites.set(query, callSite(new Error().stack));
  }

  beforeQueryExecution(query: QueryBuilder): void {
    // The mark methods refuse such a builder, so only marks written to Context.authz by hand get here; they would run unfiltered.
    if (query.Context.authz !== undefined && entryOf(query.Model) !== undefined && !query.checkMiddleware(AccessListMiddleware)) {
      throw new AuthzConfigError(`authz-orm: a query of ${nameOf(query.Model)} carries access marks but not the middleware that applies them (it was built before ${nameOf(query.Model)} was registered as an @AccessResource); build the query again and set marks with .accessible(), .within(), .unscoped(), .withAccess() or .withFields()`);
    }
    if (query instanceof SelectQueryBuilder) this.guardSelect(query);
    else if (query instanceof UpdateQueryBuilder || query instanceof DeleteQueryBuilder) this.guardSync(query);
  }

  protected guardSelect(query: SelectQueryBuilder): void {
    // A sub-query returns no rows to the caller, and the ORM refuses to run it on its own: the statement around it is judged.
    if (query.CorrelationSource !== undefined) return;
    const entry = entryOf(query.Model);
    // The read sync() and update() use to tell existing junction rows from missing ones; its rows never reach the caller.
    if (!entry || query.Context.relationSync !== undefined || authorized(query)) return;
    if ((isSingleObjectLoad(query, entry) || isConfinedSingleObjectLoad(query, entry, confinementOf(query))) && routeDecisionCovers()) return;
    const mode = guardMode();
    if (mode === 'off') return;
    // .accessible() is refused on a recursive query, so the message does not offer it.
    const [select, helpers] = query.CteRecursive === undefined ? ['a select', '.accessible(permission), .unscoped(reason) or runAs(SYSTEM)'] : ['a recursive select', '.unscoped(reason) or runAs(SYSTEM)'];
    const message = `authz-orm: ${select} of ${nameOf(query.Model)} (@AccessResource '${entry.type}') runs without ${helpers}`;
    if (mode === 'throw') throw new AuthzConfigError(message);
    const site = this.sites.get(query) ?? UNKNOWN_SITE;
    ormLog().warnOnce(`unguarded-select:${site}`, { select, model: nameOf(query.Model), resourceType: entry.type, helpers, site }, 'authz-orm: ${select} of ${model} (@AccessResource ${resourceType}) runs without ${helpers} (${site})');
  }

  /** Only the statements a relation list's sync() builds itself; the app's own updates and deletes stay unguarded. */
  protected guardSync(query: UpdateQueryBuilder<unknown> | DeleteQueryBuilder<unknown>): void {
    const sync = query.Context.relationSync;
    const entry = sync !== undefined ? entryOf(query.Model) : undefined;
    if (sync === undefined || !entry || authorized(query)) return;
    const mode = guardMode();
    if (mode === 'off') return;
    const owner = nameOf(sync.owner);
    const model = nameOf(query.Model);
    if (mode === 'throw') throw new AuthzConfigError(`authz-orm: sync() of ${owner}.${sync.relation} writes ${model} (@AccessResource '${entry.type}') without .accessible(permission), .unscoped(reason) or runAs(SYSTEM)`);
    // Taken when about to warn: the awaits of sync() keep the app's frame on the async stack, except behind a driver's
    // queue of outermost transactions (SQLite), whose .then() ends that stack; the relation then stands in for it.
    const site = callSite(deepStack());
    const key = site === UNKNOWN_SITE ? `${owner}.${sync.relation}` : site;
    ormLog().warnOnce(`unguarded-sync:${key}`, { owner, relation: sync.relation, model, resourceType: entry.type, site }, "authz-orm: sync() of ${owner}.${relation} writes ${model} (@AccessResource '${resourceType}') without .accessible(permission), .unscoped(reason) or runAs(SYSTEM) (${site})");
  }
}
