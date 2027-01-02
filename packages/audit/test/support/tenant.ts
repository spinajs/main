import { AsyncLocalStorage } from 'node:async_hooks';
import { DI } from '@spinajs/di';
import { TenantContext } from '@spinajs/principal';

const tenants = new AsyncLocalStorage<string>();

export class TestTenantContext extends TenantContext {
  public current(): string | undefined {
    return tenants.getStore();
  }
}

DI.register(TestTenantContext).as(TenantContext);

/** Runs `fn` in the scope of tenant `id`, '*' across all tenants. */
export function inTenant<T>(id: string, fn: () => T): T {
  return tenants.run(id, fn);
}
