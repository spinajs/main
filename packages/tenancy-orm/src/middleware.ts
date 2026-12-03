import { Injectable } from '@spinajs/di';
import { NotSupported } from '@spinajs/exceptions';
import { DeleteQueryBuilder, InsertQueryBuilder, QueryMiddleware, SelectQueryBuilder, UpdateQueryBuilder } from '@spinajs/orm';
import type { QueryBuilder } from '@spinajs/orm';
import { TenantRequired, tenantScope } from '@spinajs/tenancy';
import type { TenantScope } from '@spinajs/tenancy';

import { confine } from './confine.js';
import { embeddedSelects } from './embedded.js';
import { stamp } from './insert.js';
import { hasTenantModels, nameOf } from './registry.js';
import { keepTenantColumn, refuseJoinedTenantTables, refusePartlyFiltered, requireCondition } from './shapes.js';
import { isStatement, requireColumn, statementName, targetOf } from './target.js';
import type { TenantTarget } from './target.js';
import { refuseEscapeUnderRls } from './session.js';
import { keepOneScopePerTransaction } from './transaction.js';

/** `.acrossTenants(reason)` is the all-tenants scope of one statement. */
function statementScope(query: QueryBuilder): TenantScope | undefined {
  const reason = query.Context.tenancy?.across;
  // A blank reason can only have been written past .acrossTenants(): it is no mark, the statement stays in its scope.
  return reason === undefined || reason.trim() === '' ? tenantScope() : { kind: 'all', reason };
}

/** Row mode (T9): confines every statement built from a tenant model to the tenant scope it runs in. */
@Injectable(QueryMiddleware)
export class TenantScopeMiddleware extends QueryMiddleware {
  // Ahead of the authz middlewares (90 to 100): their filter then wraps a statement that is already confined.
  public order = 80;

  afterQueryCreation(_query: QueryBuilder): void {}

  beforeQueryExecution(query: QueryBuilder): void {
    if (!hasTenantModels() || !isStatement(query)) return;
    this.scopeStatement(query);
    this.scopeEmbedded(query);
  }

  /**
   * A select compiled into the statement never runs the query middlewares itself, so each one is scoped here as if it
   * were a statement: by its own `.acrossTenants()` mark, not the statement's. Outer before inner, so the walk also
   * reaches a sub-query that confine() moved into a group.
   */
  private scopeEmbedded(query: QueryBuilder): void {
    for (const sub of embeddedSelects(query)) {
      this.scopeStatement(sub);
      this.scopeEmbedded(sub);
    }
  }

  private scopeStatement(query: QueryBuilder): void {
    const scope = statementScope(query);
    keepOneScopePerTransaction(query, scope);
    const target = targetOf(query);
    if (target === undefined) {
      if (query instanceof SelectQueryBuilder) refuseJoinedTenantTables(query, scope);
      return;
    }
    const name = statementName(query, target.entry);
    if (scope === undefined) throw new TenantRequired(`tenancy-orm: ${name} needs a tenant scope: run it inside runInTenant(), or leave the scope with a declared reason`);
    refuseEscapeUnderRls(query, scope, name);
    if (!target.owned) {
      if (query instanceof UpdateQueryBuilder) keepTenantColumn(query, target.entry, scope);
      if (scope.kind === 'all') return;
      throw new NotSupported(`tenancy-orm: ${name} does not go through the model's own query, so it is not filtered by tenant yet (v4-td-03-row-mode-conformance); query ${nameOf(target.entry.model)} itself, or run it inside runAcrossTenants(reason)`);
    }
    this.confineStatement(query, target, scope);
  }

  /** A statement built from the tenant model on its own table, in a tenant or the all-tenants scope. */
  protected confineStatement(query: QueryBuilder, target: TenantTarget, scope: TenantScope): void {
    requireColumn(query, target.entry);
    if (query instanceof InsertQueryBuilder) {
      stamp(query, target.entry, scope);
      return;
    }
    if (query instanceof UpdateQueryBuilder) keepTenantColumn(query, target.entry, scope);
    if (scope.kind === 'all') return;
    if (query instanceof SelectQueryBuilder) refusePartlyFiltered(query, statementName(query, target.entry));
    if (query instanceof UpdateQueryBuilder) requireCondition(query, target.entry);
    if (query instanceof SelectQueryBuilder || query instanceof UpdateQueryBuilder || query instanceof DeleteQueryBuilder) confine(query, target.entry.column, scope.tenant.id);
  }
}
