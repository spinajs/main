import { Injectable } from '@spinajs/di';

/** Whose instances and runs a caller of the service sees: one tenant's, those of no tenant, or every tenant's. */
export type ScheduleVisibility =
  | { readonly kind: 'tenant'; readonly id: string }
  | { readonly kind: 'none' }
  | { readonly kind: 'all' };

/**
 * The tenants a `tenancy: 'each'` schedule has an instance for, and the scope a caller of the service runs in.
 * `@spinajs/tenancy/scheduler` implements it; the default knows no tenant.
 */
export abstract class ScheduleTenancy {
  /** The ids of the active tenants. */
  public abstract activeTenants(): Promise<readonly string[]>;

  /** The calling code's scope: a tenant, no tenant scope (rows of no tenant only), or all tenants (every row). */
  public abstract visibility(): ScheduleVisibility;

  /** Whether this process puts a tenant's run in its tenant: the hook that enters this source's tenants is registered. */
  public abstract entersRuns(): boolean;
}

/**
 * Without a tenant source a per-tenant schedule has no instance, and every caller sees the rows of no tenant, which in
 * an application without tenants are all of them.
 */
@Injectable(ScheduleTenancy)
export class NoScheduleTenancy extends ScheduleTenancy {
  public activeTenants(): Promise<readonly string[]> {
    return Promise.resolve([]);
  }

  public visibility(): ScheduleVisibility {
    return { kind: 'none' };
  }

  public entersRuns(): boolean {
    return false;
  }
}
