import { Injectable } from '@spinajs/di';
import { InvalidOperation, NotSupported } from '@spinajs/exceptions';
import { JoinMethod, QueryMethod, QueryMiddleware, RelationType, extractModelDescriptor, forQueries } from '@spinajs/orm';
import type { IQueryJoin } from '@spinajs/orm';
import { TenantRequired } from '@spinajs/tenancy';
import type { TenantScope } from '@spinajs/tenancy';

import { requirePlacement } from './placements.js';
import { tenantTableSpelledAs } from './shapes.js';
import { statementScope } from './statement-scope.js';
import { requireColumn } from './target.js';
import { TenantModels, nameOf } from './tenant-models.js';
import type { TenantModelEntry } from './tenant-models.js';

// A right, full or cross join also returns joined rows its ON does not match, so a condition there confines nothing.
const CONFINED_BY_ON: readonly JoinMethod[] = [JoinMethod.INNER, JoinMethod.LEFT, JoinMethod.LEFT_OUTER];

/**
 * The ORM joins a many-to-many target with a right join into the relation's junction select. When the junction is a
 * tenant model, the statement rule's WHERE names its tenant column, so a target row the ON did not match is dropped.
 */
function confinedByOn(models: TenantModels, join: IQueryJoin): boolean {
  if (CONFINED_BY_ON.includes(join.method)) return true;
  if (join.method !== JoinMethod.RIGHT && join.method !== JoinMethod.RIGHT_OUTER) return false;
  if (join.relation?.Type !== RelationType.ManyToMany || !models.has(join.relation.JunctionModel)) return false;
  const junction = extractModelDescriptor(join.relation.JunctionModel)?.TableName;
  const table: unknown = join.query.Table;
  return junction !== undefined && typeof table === 'string' && table.toLowerCase() === junction.toLowerCase();
}

function joinName(join: IQueryJoin): string {
  const relation = join.relation === undefined ? '' : ` (relation ${join.relation.Name})`;
  const root = join.query.Model === undefined ? 'a builder without a model' : nameOf(join.query.Model);
  return `the join of tenant table ${join.table} as ${join.alias}${relation} in a select on ${root}`;
}

// No other hook sees every join, so a statement that is about to run with no scope is refused here. toDB() called by
// hand only prints: nothing is read, and the join is printed without a tenant condition.
function tenantOf(join: IQueryJoin, scope: TenantScope | undefined, what: string): string | undefined {
  if (scope?.kind === 'tenant') return scope.tenant.id;
  if (!join.executing) return undefined;
  throw new TenantRequired(`tenancy-orm: ${what} needs a tenant scope: run it inside runInTenant(), or leave the scope with a declared reason`);
}

/** The tenant model a join reads: the one it names, or for a join by table name, the one that maps the table. */
function joinedTable(models: TenantModels, join: IQueryJoin, joined: unknown): { readonly model: unknown; readonly entry: TenantModelEntry } | undefined {
  if (joined === undefined) return models.ofTable(join.table);
  const entry = models.of(joined);
  return entry === undefined ? undefined : { model: joined, entry };
}

function confinable(models: TenantModels, join: IQueryJoin, joined: unknown, what: string): TenantModelEntry {
  const target = joinedTable(models, join, joined);
  if (target === undefined) {
    throw new NotSupported(`tenancy-orm: ${what} does not read it through a tenant model (${joined === undefined ? 'no model' : nameOf(joined)}), so it cannot be filtered by tenant; join the tenant model, or run it inside runAcrossTenants(reason)`);
  }
  if (!confinedByOn(models, join)) {
    throw new NotSupported(`tenancy-orm: ${what} is a ${join.method}, which also returns joined rows its ON does not match; use a left or an inner join, or run it inside runAcrossTenants(reason)`);
  }
  // Without a join model the SQL reads the join's table name, not the table of the relation's model.
  const table = join.model === undefined ? extractModelDescriptor(joined)?.TableName : undefined;
  if (table !== undefined && table.toLowerCase() !== join.table.toLowerCase()) {
    throw new NotSupported(`tenancy-orm: ${what} follows a relation to ${nameOf(joined)}, whose table is ${table}, not ${join.table}; join ${table}, or run it inside runAcrossTenants(reason)`);
  }
  requireColumn(target.model, target.entry);
  return target.entry;
}

/**
 * Row mode for joined tables: a join of a tenant table reads the rows of the tenant scope its SQL is built in. The
 * condition goes into the join's ON, so a row of another tenant reads as no match and the joining row stays.
 */
// The ORM asks the middlewares registered for a joined table under the SELECT method.
@Injectable(QueryMiddleware, { when: forQueries({ methods: [QueryMethod.SELECT] }) })
export class TenantJoinMiddleware extends QueryMiddleware {
  // With TenantScopeMiddleware, ahead of the authz middlewares (90 to 100).
  public order = 80;

  onJoin(join: IQueryJoin): void {
    const models = join.query.Container.resolve(TenantModels);
    if (!models.Any) return;
    const joined = join.model ?? join.relation?.TargetModel;
    const entry = models.of(joined);
    const mapped = entry !== undefined || models.ofTable(join.table) !== undefined;
    const spelled = mapped ? undefined : tenantTableSpelledAs(models, join.table);
    if (!mapped && spelled === undefined) return;
    const scope = statementScope(join.query);
    if (entry?.isolation === 'schema') {
      // no tenant column to confine by; the table exists only on its tenant's connection, so the all-tenants scope is refused too
      if (join.executing) requirePlacement(join.query, joinName(join), scope);
      return;
    }
    if (scope?.kind === 'all') return;
    const what = joinName(join);
    const tenant = tenantOf(join, scope, what);
    if (tenant === undefined) return;
    if (spelled !== undefined) {
      throw new InvalidOperation(`tenancy-orm: ${what} names a table a database may take for tenant table ${spelled.table} of ${nameOf(spelled.model)}; name it ${spelled.table}`);
    }
    const { column } = confinable(models, join, joined, what);
    join.on(function () {
      this.where(column, tenant);
    });
  }
}
