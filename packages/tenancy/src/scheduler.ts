import { DI, Injectable } from '@spinajs/di';
import { ScheduleRunHook, ScheduleTenancy, deleteScheduleTenantRows } from '@spinajs/scheduler';
import type { ScheduleRunInfo, ScheduleVisibility } from '@spinajs/scheduler';
import { TenantDataPart, admitTenant, assertDeletingTenant, tenantRegistry, tenantScope, tenantScopeOf } from './index.js'; // the entry registers the registries: a loop process may load nothing else
import type { TenantDataPartContext } from './index.js';
import { establishTenantScope } from './scope.js';

/** Below the default order: a hook of another package (authz, audit) runs inside the run's tenant. */
export const TENANT_SCHEDULE_HOOK_ORDER = -100;

/**
 * Runs a schedule run inside the tenant of its instance, once the registry admits it, and a run of the global instance
 * with no tenant scope. The store starts empty: the loop may run inside whatever context resolved or woke it, and a run
 * takes along neither that scope nor its principal.
 */
@Injectable(ScheduleRunHook)
export class TenantScheduleRunHook extends ScheduleRunHook {
  public override readonly order: number = TENANT_SCHEDULE_HOOK_ORDER;

  public async aroundRun<T>(run: ScheduleRunInfo, next: () => Promise<T>): Promise<T> {
    if (!run.tenant) return establishTenantScope(undefined, next, { inherit: false });
    const tenant = await admitTenant(run.tenant.id);
    return establishTenantScope(tenantScopeOf(tenant.id), next, { inherit: false });
  }
}

/** The active tenants of the registry for `tenancy: 'each'` schedules, and the scope a caller of the scheduler service is in. */
@Injectable(ScheduleTenancy)
export class TenantScheduleTenancy extends ScheduleTenancy {
  public async activeTenants(): Promise<readonly string[]> {
    const ids: string[] = [];
    // a registry that ignores the filter must not give a suspended tenant an instance
    for await (const tenant of (await tenantRegistry()).list({ states: ['active'] })) {
      if (tenant.state === 'active') ids.push(tenant.id);
    }
    return ids;
  }

  public visibility(): ScheduleVisibility {
    const scope = tenantScope();
    if (scope?.kind === 'tenant') return { kind: 'tenant', id: scope.tenant.id };
    return scope?.kind === 'all' ? { kind: 'all' } : { kind: 'none' };
  }

  public entersRuns(): boolean {
    return (DI.getRegisteredTypes<ScheduleRunHook>(ScheduleRunHook) ?? []).includes(TenantScheduleRunHook);
  }
}

/** The schedule instances and runs of a deleted tenant go with it; none is exported. */
@Injectable(TenantDataPart)
export class TenantSchedulerPart extends TenantDataPart {
  public readonly name = 'scheduler';

  public readonly order = 20;

  public readonly module = '@spinajs/tenancy/scheduler';

  public async purge(context: TenantDataPartContext): Promise<void> {
    await this.sweep(context);
  }

  public override sweep(context: TenantDataPartContext): Promise<number> {
    assertDeletingTenant(context, 'the schedule instances and runs');
    return deleteScheduleTenantRows(context.tenant.id);
  }
}
