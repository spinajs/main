import { AsyncLocalStorage } from 'node:async_hooks';
import { DI } from '@spinajs/di';
import { QueryMiddleware, SelectQueryBuilder, UpdateQueryBuilder } from '@spinajs/orm';
import type { QueryBuilder } from '@spinajs/orm';
import { TenantContext } from '@spinajs/principal';

const tenants = new AsyncLocalStorage<string>();

class TestTenantContext extends TenantContext {
  public current(): string | undefined {
    return tenants.getStore();
  }
}

DI.register(TestTenantContext).as(TenantContext);

/** Runs `fn` in the scope of tenant `id`, '*' across all tenants. */
export function inTenant<T>(id: string, fn: () => T): T {
  return tenants.run(id, fn);
}

/** Stands in for tenancy-orm inside tenant acme: confines what is marked with `Context.scopedBy`. */
class ConfineToAcme extends QueryMiddleware {
  afterQueryCreation(): void {}
  beforeQueryExecution(query: QueryBuilder): void {
    const column = query.Context.scopedBy;
    if (column === undefined) return;
    // Each builder on its own: the union of the two has no where() overload that takes a column and a value.
    if (query instanceof SelectQueryBuilder) query.where(column, 'acme');
    else if (query instanceof UpdateQueryBuilder) query.where(column, 'acme');
  }
  afterQueryExecution(): void {}
}

export async function confinedToAcme<T>(fn: () => Promise<T>): Promise<T> {
  DI.register(ConfineToAcme).as(QueryMiddleware);
  DI.uncache(Array.ofType(QueryMiddleware));
  try {
    return await fn();
  } finally {
    DI.unregister(ConfineToAcme);
    DI.uncache(ConfineToAcme);
    DI.uncache(Array.ofType(QueryMiddleware));
  }
}
