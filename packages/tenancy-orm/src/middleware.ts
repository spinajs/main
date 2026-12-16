import { Injectable } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';
import { DeleteQueryBuilder, InsertQueryBuilder, QueryMiddleware, RelationType, SelectQueryBuilder, TruncateTableQueryBuilder, UpdateQueryBuilder, forQueries } from '@spinajs/orm';
import type { QueryBuilder } from '@spinajs/orm';
import { TenantRequired } from '@spinajs/tenancy';
import type { TenantScope } from '@spinajs/tenancy';

import { confine } from './confine.js';
import { embeddedSelects } from './embedded.js';
import { refuseForeignTenantKeys } from './foreign-keys.js';
import { stamp } from './insert.js';
import { placedColumnsReady, requirePlacement } from './placements.js';
import { keepUpsertInItsTenant } from './upsert.js';
import { keepTenantColumn, refuseTenantColumnSpelling, refuseTenantTableSpelling, requireCondition } from './shapes.js';
import { statementScope } from './statement-scope.js';
import { STATEMENT_METHODS, isStatement, requireColumn, statementName, targetOf, verbOf } from './target.js';
import type { TenantTarget } from './target.js';
import { refuseEscapeUnderRls } from './session.js';
import { TenantModels, nameOf } from './tenant-models.js';
import { keepOneScopePerTransaction } from './transaction.js';

function refuseUnconfined(query: QueryBuilder): void {
  const builtBy = query.Context.unconfined;
  if (builtBy === undefined || statementScope(query)?.kind !== 'tenant') return;
  throw new NotSupported(`tenancy-orm: ${builtBy} reads or changes the rows of every tenant, which a tenant scope cannot confine; run it outside the tenant scope, or inside runAcrossTenants(reason)`);
}

function confineScoped(query: QueryBuilder): void {
  const column = query.Context.scopedBy;
  if (column === undefined) return;
  const scope = statementScope(query);
  if (scope?.kind !== 'tenant') return;
  const table = String(query.Table);
  if (query instanceof SelectQueryBuilder) {
    const toOne = query.Relations.find((relation) => relation.Descriptor.Type === RelationType.One);
    if (toOne !== undefined) {
      throw new NotSupported(`tenancy-orm: select on ${table} populates the to-one relation ${toOne.Name}, which Context.scopedBy does not confine; load it in a query of its own, or run it inside runAcrossTenants(reason)`);
    }
    if (query.CteRecursive !== undefined) {
      throw new NotSupported(`tenancy-orm: select on ${table} is a recursive query, which Context.scopedBy does not confine; walk the tree with queries of its own, or run it inside runAcrossTenants(reason)`);
    }
  } else if (query instanceof UpdateQueryBuilder) {
    keepTenantColumn(query, { table, column }, scope);
    requireCondition(query, { table });
  } else if (!(query instanceof DeleteQueryBuilder)) {
    throw new NotSupported(`tenancy-orm: ${verbOf(query)} on ${table} is marked with Context.scopedBy, which confines a select, an update or a delete only`);
  }
  confine(query, column, scope.tenant.id);
}

/**
 * Row mode (T9): confines every statement built from a tenant model to the tenant scope it runs in. No model or table
 * filter: it also refuses tenant tables reached without their model and through joins.
 */
@Injectable(QueryMiddleware, { when: forQueries({ methods: STATEMENT_METHODS }) })
export class TenantScopeMiddleware extends QueryMiddleware {
  // Ahead of the authz middlewares (90 to 100): their filter then wraps a statement that is already confined.
  public order = 80;

  async beforeQueryExecution(query: QueryBuilder): Promise<void> {
    // Ahead of the gate: rows of every tenant (the decision log, an audit trail) exist while no tenant model is registered.
    refuseUnconfined(query);
    confineScoped(query);
    // hasTenantModels() is read here, not in `when`: a builder may hold a list resolved before the first registerTenantModel().
    // isStatement() covers a registration without the `when`.
    if (!query.Container.resolve(TenantModels).Any || !isStatement(query)) return;
    const confined = this.scopeStatement(query);
    // an embedded select on a schema-mode model waits for its columns too
    await Promise.all([confined?.ready, ...this.scopeEmbedded(query)]);
    if (confined !== undefined) await refuseForeignTenantKeys(query, confined.target, confined.scope);
    await this.keepUpsertAcrossTenants(query);
  }

  /** Across tenants an upsert never changes a row of another tenant; a promise when it reads the conflict rows first. */
  private keepUpsertAcrossTenants(query: QueryBuilder): Promise<void> | undefined {
    if (!(query instanceof InsertQueryBuilder) || (!query.Update && !query.Replace) || statementScope(query)?.kind !== 'all') return undefined;
    const target = targetOf(query);
    return target === undefined ? undefined : keepUpsertInItsTenant(query, target.entry);
  }

  /**
   * A select compiled into the statement never runs the query middlewares itself, so each one is scoped here as if it
   * were a statement: by its own `.acrossTenants()` mark, not the statement's. Outer before inner, so the walk also
   * reaches a sub-query that confine() moved into a group.
   */
  private scopeEmbedded(query: QueryBuilder): Array<void | Promise<void>> {
    return embeddedSelects(query).flatMap((sub) => [this.scopeStatement(sub)?.ready, ...this.scopeEmbedded(sub)]);
  }

  /** The tenant table and scope of a statement that runs on one, else undefined. */
  private scopeStatement(query: QueryBuilder): { target: TenantTarget; scope: TenantScope; ready?: void | Promise<void> } | undefined {
    const scope = statementScope(query);
    keepOneScopePerTransaction(query, scope);
    const target = targetOf(query);
    if (target === undefined) {
      refuseTenantTableSpelling(query, scope);
      return undefined;
    }
    const name = statementName(query, target.entry);
    if (target.entry.isolation === 'schema') return this.scopePlaced(query, target, scope, name);
    if (scope === undefined) throw new TenantRequired(`tenancy-orm: ${name} needs a tenant scope: run it inside runInTenant(), or leave the scope with a declared reason`);
    refuseEscapeUnderRls(query, scope, name);
    if (query instanceof TruncateTableQueryBuilder && scope.kind === 'tenant') {
      throw new NotSupported(`tenancy-orm: ${name} would empty the table for every tenant; delete the tenant's rows with a delete inside the tenant, or run it inside runAcrossTenants(reason)`);
    }
    // A builder without a model reads the table it names, so inside a tenant it is confined as the model's own query is.
    if (!target.owned && (scope.kind === 'all' || query.Model !== undefined)) {
      if (query instanceof UpdateQueryBuilder) keepTenantColumn(query, target.entry, scope);
      // another model's relations do not describe this table; a builder without a model reads it through the class that maps it
      if (scope.kind === 'all') return query.Model === undefined ? { target, scope } : undefined;
      throw new NotSupported(
        `tenancy-orm: ${verbOf(query)} on ${String(query.Table)} goes through model ${nameOf(query.Model)}, which does not map that table as tenant model ${nameOf(target.entry.model)} of ${target.entry.table}, so the tenant column cannot be shown; query ${nameOf(target.entry.model)} itself, or run it inside runAcrossTenants(reason)`,
      );
    }
    this.confineStatement(query, target, scope);
    return { target, scope };
  }

  /** The tenant's own table is the confinement: no predicate, no stamp; a joined row-mode table is confined by onJoin. */
  private scopePlaced(query: QueryBuilder, target: TenantTarget, scope: TenantScope | undefined, name: string): { target: TenantTarget; scope: TenantScope; ready?: void | Promise<void> } | undefined {
    requirePlacement(query, name, scope);
    return scope?.kind === 'tenant' ? { target, scope, ready: placedColumnsReady(query, name, scope.tenant.id) } : undefined;
  }

  /**
   * A statement of the tenant model on its own table, in a tenant or the all-tenants scope, and a statement without a
   * model on a tenant table inside a tenant.
   */
  protected confineStatement(query: QueryBuilder, target: TenantTarget, scope: TenantScope): void {
    requireColumn(target.model, target.entry);
    if (query instanceof InsertQueryBuilder) {
      if (query.Model === undefined && scope.kind === 'tenant') refuseTenantColumnSpelling(query, target.entry);
      stamp(query, target.entry, scope);
      return;
    }
    if (query instanceof UpdateQueryBuilder) keepTenantColumn(query, target.entry, scope);
    if (scope.kind === 'all') return;
    if (query instanceof UpdateQueryBuilder) requireCondition(query, target.entry);
    if (query instanceof SelectQueryBuilder || query instanceof UpdateQueryBuilder || query instanceof DeleteQueryBuilder) confine(query, target.entry.column, scope.tenant.id, query.Model);
  }
}
