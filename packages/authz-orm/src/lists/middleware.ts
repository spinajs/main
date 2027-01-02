import { AccessDenied, AuthzConfigError, FALSE, authz, authzStorage, currentPrincipal } from '@spinajs/authz';
import type { AccessPlan, AuthzService, Decision, DenyReason, Permission, Principal, ResourceType } from '@spinajs/authz';
import { Injectable } from '@spinajs/di';
import { ColumnMethodStatement, DeleteQueryBuilder, GroupByStatement, QueryMiddleware, SelectQueryBuilder, UpdateQueryBuilder, WhereBuilder, captureReadScope, createQuery, extractModelDescriptor, forQueries, queryOf, supportsRowLocks } from '@spinajs/orm';
import type { IQueryStatement, IWhereBuilder, QueryBuilder, RelationSyncOrigin } from '@spinajs/orm';

import { auditUnscoped, ormDomain, ormLog } from '../host.js';
import { RECURSIVE_QUERY, SUB_QUERY_ROWS } from '../marker.js';
import type { AccessMarks } from '../marker.js';
import type { PlanRow } from '../plan/index.js';
import { entryOf, isResourceModel, nameOf, requireSingleKey } from '../registry.js';
import type { ResourceEntry } from '../registry.js';
import { AccessFieldMiddleware, accessColumn, accessField } from './access-field.js';
import { AUTHZ_SOURCE, accessRead } from './cache-read.js';
import { applyWithin, planFilter } from './render.js';
import { RowFieldsMiddleware, fieldConditions, fieldsColumn } from './row-fields.js';
import { planRow } from './row.js';

type Where = IWhereBuilder<unknown>;
type Statements = { _statements: IQueryStatement[] };
type Filter = (where: Where) => void;
type Sync = RelationSyncOrigin;
type SyncStatement = UpdateQueryBuilder<unknown> | DeleteQueryBuilder<unknown>;

interface ListFilters {
  readonly filters: Filter[];
  /** The plan of `.accessible()` added a filter, as opposed to `.within()` alone. */
  readonly byPlan: boolean;
  /** The plan of `.accessible()`, when it was asked. */
  readonly plan?: AccessPlan;
}

/** A filtered sync() statement, checked after it ran. */
interface SyncCheck {
  readonly statement: SyncStatement;
  readonly sync: Sync;
  readonly run: ListRun;
  readonly byPlan: boolean;
  /** The statement's own conditions, without the filters. */
  readonly conditions: readonly IQueryStatement[];
}

function denied(domain: string, principal: Principal, permission: Permission, type: ResourceType, reason: DenyReason): Decision {
  return Object.freeze({ allowed: false, permission, resource: Object.freeze({ type }), principal: Object.freeze({ type: principal.type, id: principal.id }), residual: FALSE, fields: Object.freeze({ read: Object.freeze([]), write: Object.freeze([]) }), roles: Object.freeze({}), reason, domain });
}

/**
 * The ORM joins where statements without grouping them, so `(caller) AND (filters)` needs the caller's
 * statements moved into one group first; HAVING statements stay where they are. `apply` runs before the
 * query changes, so a filter that throws leaves the query as the caller wrote it. Answers the statements it added: one
 * group per filter.
 */
export function restrict(query: QueryBuilder, apply: (where: Where) => void): readonly IQueryStatement[] {
  const filters = detached(query, apply);
  const statements = (query as unknown as Statements)._statements;
  const callers = statements.filter((s) => s.IsAggregate !== true);
  const aggregates = statements.filter((s) => s.IsAggregate === true);
  statements.length = 0;
  const where = query as unknown as Where;
  if (callers.length > 0) {
    where.where(function (this: Where) {
      (this as unknown as Statements)._statements.push(...callers);
    } as never);
  }
  statements.push(...filters.Statements, ...aggregates);
  return filters.Statements;
}

/** Conditions built in a group of `query` that is not attached to it yet. */
function detached(query: QueryBuilder, apply: (where: Where) => void): Where {
  const where = new WhereBuilder<unknown>(query as never);
  apply(where);
  return where;
}

/** One restrict: the caller's where becomes one group, ANDed with every filter; the statements it added. */
function restrictAll(query: QueryBuilder, filters: readonly Filter[]): readonly IQueryStatement[] {
  return restrict(query, (where) => {
    for (const apply of filters) {
      where.where(function () {
        apply(this);
      });
    }
  });
}

/** The update or delete a relation list's sync() built itself, undefined for any other builder. */
function syncOf(query: QueryBuilder): { readonly statement: SyncStatement; readonly sync: Sync } | undefined {
  if (!(query instanceof UpdateQueryBuilder || query instanceof DeleteQueryBuilder)) return undefined;
  const sync = query.Context.relationSync;
  return sync === undefined ? undefined : { statement: query, sync };
}

/** The statement a sub-query is compiled into: the end of its chain of outer queries. */
function statementOf(sub: SelectQueryBuilder): QueryBuilder {
  let query: QueryBuilder = sub;
  for (;;) {
    const outer = query instanceof SelectQueryBuilder ? query.CorrelationSource : undefined;
    if (outer === undefined) return query;
    query = queryOf(outer);
  }
}

/**
 * COUNT, SUM and the like over several resources: no row is one of them, and PostgreSQL refuses a per-row column next to
 * the aggregate. Grouped by the resource id, each row is still one resource.
 */
function isAggregate(query: SelectQueryBuilder, idColumn: string): boolean {
  return query.getColumns().some((column) => column instanceof ColumnMethodStatement) && !query.GroupStatements.some((group) => group instanceof GroupByStatement && group.Expression === idColumn);
}

/** On a sub-query only `.accessible()`, `.within()` and `.unscoped()` mean something: its rows reach nobody. */
function refuseOnSubQuery(sub: SelectQueryBuilder, marks: AccessMarks): void {
  if (marks.withAccess !== undefined || marks.withFields !== undefined) {
    throw new AuthzConfigError(`authz-orm: ${marks.withAccess !== undefined ? '.withAccess()' : '.withFields()'} ${SUB_QUERY_ROWS}`);
  }
  if (marks.accessible === undefined && marks.within === undefined) return;
  // The recursive part of a CTE is built without the where: the mark would filter the start rows only.
  if (sub.CteRecursive !== undefined) {
    throw new AuthzConfigError(`authz-orm: an access mark on a recursive sub-query of ${nameOf(sub.Model)} would filter its start rows only, not the rows the walk adds; filter the rows the walk found with their own .accessible() query`);
  }
  // A sync() is never partial, and its check after the write runs only for the statement's own marks.
  const sync = statementOf(sub).Context.relationSync;
  if (sync !== undefined) {
    throw new AuthzConfigError(`authz-orm: an access mark on a sub-query of the sync() statement of ${nameOf(sync.owner)}.${sync.relation} would narrow it, and a sync() is never partial; mark the statement itself in the sync() callback`);
  }
}

function cloneInto(parent: QueryBuilder, statement: IQueryStatement): IQueryStatement {
  const c = statement.clone(parent);
  c.Boolean = statement.Boolean;
  return c;
}

/**
 * The keys of the rows `conditions` still reach in the model of `query`, read as the write capture reads a write's
 * keys: as SYSTEM, so no guard or list fires on the read, soft-deleted and archived rows included, on the statement's
 * connection and so in its transaction, in the database the statement names, with these conditions only (none a middleware added to the select at creation).
 * A locking read: under MySQL REPEATABLE READ a plain one returns the transaction's snapshot and misses a row another
 * transaction committed after it. No aggregate, as PostgreSQL refuses one with a row lock.
 */
function rowsLeft(query: SyncStatement, conditions: readonly IQueryStatement[], limit?: number): Promise<unknown[]> {
  const model = query.Model;
  if (!model) throw new AuthzConfigError('authz-orm: a sync() statement without a model cannot be counted');
  return captureReadScope().run(async () => {
    const { query: select } = createQuery(model, SelectQueryBuilder, true, query.Driver);
    if (query.Database) select.database(query.Database);
    select.withDeleted().withArchived().onPrimary();
    if (supportsRowLocks(query.Driver)) select.forShare();
    select.Statements.splice(0, select.Statements.length, ...conditions.map((s) => cloneInto(select, s)));
    const keys = extractModelDescriptor(model)?.PrimaryKey ?? [];
    if (keys.length > 0) select.columns(keys);
    if (limit !== undefined) select.take(limit);
    return select.asRaw<unknown[]>();
  });
}

export interface ListRun {
  readonly domain: string;
  readonly principal: Principal;
  readonly service: AuthzService;
  readonly entry: ResourceEntry;
  readonly marks: AccessMarks;
}

/** Plans `.accessible()` / `.withAccess()` at execution, for the principal the query runs as. */
@Injectable(QueryMiddleware, { when: forQueries({ models: isResourceModel }) })
export class AccessListMiddleware extends QueryMiddleware {
  public order = 100;

  private readonly syncChecks = new WeakMap<QueryBuilder, SyncCheck>();

  async beforeQueryExecution(query: QueryBuilder): Promise<void> {
    const marks = query.Context.authz;
    if (marks === undefined) return;
    const entry = entryOf(query.Model);
    if (!entry) return;
    requireSingleKey(query.Model, entry);
    // The select whose rows reach the caller; a sub-query is filtered and nothing else.
    const rows = query instanceof SelectQueryBuilder && query.CorrelationSource === undefined ? query : undefined;
    if (query instanceof SelectQueryBuilder && rows === undefined) refuseOnSubQuery(query, marks);
    const domain = ormDomain();
    const principal = currentPrincipal();
    if (marks.unscoped !== undefined) auditUnscoped(domain, principal, marks.unscoped, entry.type);
    if (marks.accessible === undefined && marks.withAccess === undefined && marks.within === undefined && marks.withFields === undefined) return;
    // A mark set before withRecursive() passed the method's check.
    if (query instanceof SelectQueryBuilder && query.CteRecursive !== undefined) throw new AuthzConfigError(`authz-orm: access marks of a ${nameOf(query.Model)} select are refused ${RECURSIVE_QUERY}`);
    const run: ListRun = { domain, principal, service: authz(domain), entry, marks };
    const row = planRow(query, entry);
    const sync = syncOf(query);
    const { filters, byPlan, plan } = await this.filters(run, row, sync !== undefined);
    // Every condition is compiled before the first change to the query.
    const access = rows !== undefined && marks.withAccess !== undefined && !isAggregate(rows, entry.idColumn) ? await this.accessConditions(rows, run, row) : undefined;
    const fields = rows !== undefined ? await this.fieldConditions(rows, run, row) : undefined;
    if (sync !== undefined && filters.length > 0) this.syncChecks.set(query, { ...sync, run, byPlan, conditions: sync.statement.Statements.map((s) => cloneInto(query, s)) });
    // One restrict: the caller's where becomes one group, ANDed with the plan and every .within().
    const added = filters.length > 0 ? restrictAll(query, filters) : [];
    if (rows !== undefined && access !== undefined) this.withAccess(rows, run, access);
    if (rows !== undefined && fields !== undefined) this.withFields(rows, fields);
    this.describeRead(query, run, plan, added);
  }

  /** What this filtering run read, for a result cache; the mark methods also add the scope, but every filter passes here. */
  protected describeRead(query: QueryBuilder, run: ListRun, plan: AccessPlan | undefined, added: readonly IQueryStatement[]): void {
    if (!query.Context.principalScopes?.includes(AUTHZ_SOURCE)) query.Context.principalScopes = [...(query.Context.principalScopes ?? []), AUTHZ_SOURCE];
    query.Context.principalReads = { ...query.Context.principalReads, [AUTHZ_SOURCE]: accessRead(run.marks, run.domain, plan, added) };
  }

  /**
   * A filtered sync() statement must have reached every row of its own conditions: the delete removed them, and the
   * soft-delete stamp's `whereNull(<deleted_at>)` no longer matches the rows it stamped. A row still reached was kept
   * by a filter, or was changed or inserted by another transaction before the read; either way the sync() would be
   * partial, so it is refused and its transaction rolls back. The rows left are counted only for the refusal's log.
   */
  async afterQueryExecution(query: QueryBuilder): Promise<void> {
    const check = this.syncChecks.get(query);
    if (check === undefined) return;
    this.syncChecks.delete(query);
    if ((await rowsLeft(check.statement, check.conditions, 1)).length === 0) return;
    this.refusePartialSync(check, (await rowsLeft(check.statement, check.conditions)).length);
  }

  /** The plan of `.accessible()` and every `.within()`; inside a sync() a `none` plan is AccessDenied whatever `onNone` says. */
  protected async filters(run: ListRun, row: PlanRow, inSync: boolean): Promise<ListFilters> {
    const { marks } = run;
    const filters: Filter[] = [];
    let plan: AccessPlan | undefined;
    if (marks.accessible !== undefined) {
      plan = await run.service.accessPlan(run.principal, marks.accessible, run.entry.type, marks.env);
      const filter = planFilter(plan, row);
      if (filter.kind === 'none') {
        if (marks.onNone !== 'empty' || inSync) throw new AccessDenied(denied(run.domain, run.principal, marks.accessible, run.entry.type, filter.reason));
        filters.push((where) => where.where(false));
      } else if (filter.kind === 'where') filters.push(filter.apply);
    }
    const byPlan = filters.length > 0;
    for (const refs of marks.within ?? []) filters.push((where) => applyWithin(where, refs, row));
    return { filters, byPlan, plan };
  }

  /**
   * With a plan filter the refusal is the standard AccessDenied, whose message can reach a 403 body, so what was left
   * goes to the log only. Without one, the application's own `.within()` narrowed the sync(): a configuration error.
   */
  protected refusePartialSync(check: SyncCheck, left: number): never {
    const { run, sync } = check;
    const owner = nameOf(sync.owner);
    const model = nameOf(check.statement.Model);
    const permission = run.marks.accessible;
    if (!check.byPlan || permission === undefined) throw new AuthzConfigError(`authz-orm: .within() left ${model} rows behind in sync() of ${owner}.${sync.relation}; a sync() is never partial`);
    ormLog().warn({ owner, relation: sync.relation, model, permission, left }, 'authz-orm: sync() of ${owner}.${relation} under ${permission} left ${left} ${model} rows behind; refused with AccessDenied and rolled back');
    throw new AccessDenied(denied(run.domain, run.principal, permission, run.entry.type, { code: 'no_access' }));
  }

  /** `.withFields(p)`, or `.accessible(p)` under a `fields: 'filter-rows'` route (AuthzRowFields): one condition per plan atom. */
  protected async fieldConditions(query: SelectQueryBuilder, run: ListRun, row: PlanRow): Promise<{ conditions: Where[]; middleware: RowFieldsMiddleware } | undefined> {
    const permission = run.marks.withFields ?? (authzStorage().getStore()?.AuthzRowFields === true ? run.marks.accessible : undefined);
    if (permission === undefined) return undefined;
    const target = { service: run.service, principal: run.principal, permission, type: run.entry.type, idColumn: run.entry.idColumn };
    // No row to decide on, so a hydrated one reads nothing.
    if (isAggregate(query, run.entry.idColumn)) return { conditions: [], middleware: new RowFieldsMiddleware(0, { ...target, none: { code: 'no_access' } }) };
    const plan = await run.service.accessPlan(run.principal, permission, run.entry.type, run.marks.env);
    const applies = plan.kind === 'filter' ? fieldConditions(plan, row) : [];
    const conditions = applies.map((apply) => detached(query, apply));
    const request = { ...target, ...(plan.kind === 'none' ? { none: plan.reason } : {}) };
    return { conditions, middleware: new RowFieldsMiddleware(conditions.length, request) };
  }

  protected withFields(query: SelectQueryBuilder, fields: { conditions: readonly Where[]; middleware: RowFieldsMiddleware }): void {
    if (query.getColumns().length === 0) query.select('*');
    for (const [i, condition] of fields.conditions.entries()) {
      query.selectCondition(fieldsColumn(i), function () {
        this.Statements.push(...condition.Statements);
      });
    }
    query.attachMiddleware(fields.middleware);
  }

  /** One condition per `.withAccess()` permission, in order. */
  protected async accessConditions(query: SelectQueryBuilder, run: ListRun, row: PlanRow): Promise<Where[]> {
    const conditions: Where[] = [];
    for (const permission of run.marks.withAccess ?? []) {
      const filter = planFilter(await run.service.accessPlan(run.principal, permission, run.entry.type, run.marks.env), row);
      conditions.push(detached(query, (where) => (filter.kind === 'where' ? filter.apply(where) : where.where(filter.kind === 'all'))));
    }
    return conditions;
  }

  protected withAccess(query: SelectQueryBuilder, run: ListRun, conditions: readonly Where[]): void {
    const permissions = run.marks.withAccess ?? [];
    if (query.getColumns().length === 0) query.select('*');
    for (const [i, condition] of conditions.entries()) {
      query.selectCondition(accessColumn(i), function () {
        this.Statements.push(...condition.Statements);
      });
    }
    query.attachMiddleware(new AccessFieldMiddleware(permissions, accessField()));
  }
}
