import { Injectable } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';

/** A workflow instance as the tenancy port sees it; `tenant` is null for an instance of no tenant. */
export interface WorkflowInstanceRef {
  readonly id: string;
  readonly tenant: string | null;
}

/** What a caller does to an existing instance: start it again under its id, signal, cancel or retry it. */
export type WorkflowWriteAction = 'start' | 'signal' | 'cancel' | 'retry';

/** Whose instances `get`, `details` and `list` answer: one tenant's, those of no tenant, or every one. */
export type WorkflowVisibility = { readonly kind: 'tenant'; readonly id: string } | { readonly kind: 'none' } | { readonly kind: 'all' };

/**
 * The tenant an instance belongs to, which instances a caller reads and may change, and the scope its activations
 * run in. `@spinajs/tenancy/workflow` implements it; the default records no tenant and leaves alone every instance
 * that has one.
 */
export abstract class WorkflowTenancy {
  /** The tenant a new instance belongs to: the caller's, or null. */
  public abstract tenantForStart(): string | null;

  /** The calling code's scope: a tenant, no tenant scope (instances of no tenant only), or all tenants. */
  public abstract visibility(): WorkflowVisibility;

  /** Throws when the caller may not do `action` to `instance`. */
  public abstract assertWritable(instance: WorkflowInstanceRef, action: WorkflowWriteAction): void;

  /** Runs one activation of `instance`; a throw keeps the claim until its lease expires. */
  public abstract aroundActivation<T>(instance: WorkflowInstanceRef, next: () => Promise<T>): Promise<T>;

  /** False: this process cannot enter a tenant, so the engine leaves every instance of a tenant to a replica that can. */
  public abstract entersActivations(): boolean;
}

@Injectable(WorkflowTenancy)
export class NoWorkflowTenancy extends WorkflowTenancy {
  public tenantForStart(): string | null {
    return null;
  }

  public visibility(): WorkflowVisibility {
    return { kind: 'none' };
  }

  public assertWritable(instance: WorkflowInstanceRef, action: WorkflowWriteAction): void {
    if (instance.tenant !== null) {
      throw new InvalidOperation(`workflow instance '${instance.id}' belongs to tenant "${instance.tenant}"; import @spinajs/tenancy/workflow to ${action} it`);
    }
  }

  public aroundActivation<T>(_instance: WorkflowInstanceRef, next: () => Promise<T>): Promise<T> {
    return next();
  }

  public entersActivations(): boolean {
    return false;
  }
}

export function instanceRef(row: { Id: string; Tenant?: string | null }): WorkflowInstanceRef {
  return { id: row.Id, tenant: row.Tenant ?? null };
}
