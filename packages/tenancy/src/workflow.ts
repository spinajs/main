import { Injectable, LazyInject } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';
import { WorkflowTenancy, WorkflowTenantRows } from '@spinajs/workflow';
import type { WorkflowInstanceRef, WorkflowVisibility, WorkflowWriteAction } from '@spinajs/workflow';
import { TenantMismatch, TenantRequired, admitTenant, currentTenant, tenantScope, tenantScopeOf } from './index.js'; // the entry registers the registries: an engine process may load nothing else
import { TenantDataPart, assertDeletingTenant } from './lifecycle.js';
import type { TenantDataPartContext } from './lifecycle.js';
import { establishTenantScope } from './scope.js';

/**
 * An instance belongs to the tenant it was started in and runs every activation there. A tenant's instance is reached
 * from that tenant or across all tenants, never from another tenant or from no scope.
 */
@Injectable(WorkflowTenancy)
export class TenantWorkflowTenancy extends WorkflowTenancy {
  @Logger('tenancy')
  protected Log: Log;

  public tenantForStart(): string | null {
    return currentTenant()?.id ?? null;
  }

  public visibility(): WorkflowVisibility {
    const scope = tenantScope();
    if (scope?.kind === 'tenant') return { kind: 'tenant', id: scope.tenant.id };
    return scope?.kind === 'all' ? { kind: 'all' } : { kind: 'none' };
  }

  public assertWritable(instance: WorkflowInstanceRef, action: WorkflowWriteAction): void {
    if (instance.tenant === null) return;
    const scope = tenantScope();
    if (scope?.kind === 'tenant') {
      if (scope.tenant.id === instance.tenant) return;
      throw new TenantMismatch(`cannot ${action} workflow instance '${instance.id}' from tenant "${scope.tenant.id}": it belongs to another tenant`);
    }
    if (scope?.kind === 'all') {
      this.Log.info({ instance: instance.id, tenant: instance.tenant, action, reason: scope.reason }, 'Workflow instance ${instance} of tenant ${tenant}: ${action} across tenants (${reason})');
      return;
    }
    throw new TenantRequired(`workflow instance '${instance.id}' belongs to tenant "${instance.tenant}"; ${action} it inside runInTenant()`);
  }

  /** The store starts empty: an activation takes along neither the scope nor the principal of whatever ticks the engine. */
  public async aroundActivation<T>(instance: WorkflowInstanceRef, next: () => Promise<T>): Promise<T> {
    if (instance.tenant === null) return establishTenantScope(undefined, next, { inherit: false });
    const tenant = await admitTenant(instance.tenant);
    return establishTenantScope(tenantScopeOf(tenant.id), next, { inherit: false });
  }

  public entersActivations(): boolean {
    return true;
  }
}

/** The workflow instances of a deleted tenant go with it, with their steps and events (owner answer TL-16 = A). */
@Injectable(TenantDataPart)
export class TenantWorkflowPart extends TenantDataPart {
  public readonly name = 'workflow';

  public readonly order = 30;

  public readonly module = '@spinajs/tenancy/workflow';

  /** Lazy: the parts are listed without a database. */
  @LazyInject(WorkflowTenantRows)
  protected Rows: Promise<WorkflowTenantRows>;

  public async purge(context: TenantDataPartContext): Promise<void> {
    await this.sweep(context);
  }

  public override async sweep(context: TenantDataPartContext): Promise<number> {
    assertDeletingTenant(context, 'the workflow instances');
    return (await this.Rows).purge(context.tenant.id);
  }
}
