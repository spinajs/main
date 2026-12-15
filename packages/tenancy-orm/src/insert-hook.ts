import { Autoinject, DI, Injectable } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { ModelHook, extractModelDescriptor } from '@spinajs/orm';
import type { ModelBase, ModelHookTarget, ModelRowContext } from '@spinajs/orm';
import { TenantMismatch, TenantRequired, tenantScope } from '@spinajs/tenancy';

import { TenantModels, nameOf } from './tenant-models.js';

const hasColumn = (model: unknown, column: string): boolean => extractModelDescriptor(model)?.Columns.some((c) => c.Name === column) === true;

/**
 * The insert rules of TenantScopeMiddleware for a model instance. They must run before the ORM converts the instance,
 * which refuses an empty NOT NULL tenant column before any query middleware sees the statement.
 */
@Injectable(ModelHook, { when: (model: ModelHookTarget) => DI.resolve(TenantModels).has(model) })
export class TenantInsertHook extends ModelHook {
  // Ahead of application hooks at 0, so they see the tenant column set.
  public order = -100;

  @Autoinject(TenantModels)
  protected Models: TenantModels;

  // The same check as `when`, for a registration without it (a subclass, a re-registration).
  public appliesTo(model: Class<ModelBase>): boolean {
    return this.Models.has(model);
  }

  public beforeInsert(ctx: ModelRowContext): void {
    const entry = this.Models.of(ctx.model);
    // A table without the column is refused by the middleware with InvalidOperation.
    if (entry === undefined || !hasColumn(ctx.model, entry.column)) return;

    const scope = tenantScope();
    const value: unknown = Reflect.get(ctx.instance, entry.column);
    if (scope === undefined) {
      throw new TenantRequired(`tenancy-orm: insert on tenant table ${entry.table} of ${nameOf(entry.model)} needs a tenant scope: run it inside runInTenant(), or leave the scope with a declared reason`);
    }
    if (scope.kind === 'all') {
      if (typeof value !== 'string' || value === '') throw new TenantRequired(`tenancy-orm: insert into ${entry.table} in the all-tenants scope must set ${entry.column} on every row`);
      return;
    }

    const tenant = scope.tenant.id;
    if (value === undefined || value === null) {
      Reflect.set(ctx.instance, entry.column, tenant);
      return;
    }
    if (value !== tenant) throw new TenantMismatch(`tenancy-orm: insert into ${entry.table} carries ${entry.column} ${JSON.stringify(value)} inside tenant ${JSON.stringify(tenant)}`);
  }
}
