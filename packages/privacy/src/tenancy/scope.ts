import { DI, Injectable } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { Orm } from '@spinajs/orm';
import type { ModelBaseClass } from '@spinajs/orm';
import { TenancyServices, TenantIterationAborted, currentTenant, forEachTenant, runInTenant, tenantScope } from '@spinajs/tenancy';
import type { TenantState } from '@spinajs/tenancy';
import { TenantModels, warmPlacedColumns } from '@spinajs/tenancy-orm';

import type { TenantNotVisited } from '../listener.js';
import { PersonalDataScope } from '../scope.js';
import type { TenantFailure, TenantVisit } from '../scope.js';

/** A suspended tenant still holds rows and opens a connection; a deleting or deleted one opens none. */
const VISITED: TenantState[] = ['active', 'suspended'];
/** Listed in the report; deleted tenants are not: their schema is gone. */
const NOT_VISITED: TenantState[] = ['provisioning', 'deleting'];
const LISTED: TenantState[] = [...VISITED, ...NOT_VISITED];

/** The tenant models of tenancy-orm and the tenant scope of `@spinajs/tenancy`. */
@Injectable(PersonalDataScope)
export class TenantPersonalDataScope extends PersonalDataScope {
  /** `has()`, not `of()`: it never throws for a tenant model whose options cannot be served. */
  public isTenantModel(model: ModelBaseClass): boolean {
    return DI.resolve(TenantModels).has(model);
  }

  public currentTenant(): string | undefined {
    return currentTenant()?.id;
  }

  public acrossTenants(): boolean {
    return tenantScope()?.kind === 'all';
  }

  /**
   * The columns of schema-mode models are read from a tenant schema, at boot without waiting for it. Until then the
   * nullability of their keys is unknown and blocks the plan, so the first call of a fresh process waits for the read.
   */
  public async ready(): Promise<void> {
    await warmPlacedColumns(await DI.resolve(Orm));
  }

  public placed(model: ModelBaseClass): boolean {
    return DI.resolve(TenantModels).isolationOf(model) === 'schema';
  }

  /**
   * Lists the tenants before and after forEachTenant's pass, whose pages are read lazily: a tenant in a visited state at
   * either listing that the pass did not reach changed state while it ran, and fails the visit instead of going unnamed.
   * The first listing also fails a broken registry before any tenant is written.
   */
  public async eachTenant(fn: (tenant: string) => Promise<void>): Promise<TenantVisit> {
    const { registry } = await DI.RootContainer.resolve(TenancyServices);
    const listed = async (): Promise<Map<string, TenantState>> => {
      const states = new Map<string, TenantState>();
      for await (const t of registry.list({ states: LISTED })) if (LISTED.includes(t.state)) states.set(t.id, t.state);
      return states;
    };
    const before = await listed();
    const visited = new Set<string>();
    let failed: TenantFailure[];
    try {
      const report = await forEachTenant(
        (t) => {
          visited.add(t.id);
          return fn(t.id);
        },
        { states: VISITED },
      );
      failed = [...report.failed];
    } catch (err) {
      if (!(err instanceof TenantIterationAborted)) throw err;
      failed = [...err.report.failed, { tenant: '(registry)', error: err.cause }];
    }
    let after = before;
    try {
      after = await listed();
    } catch (err) {
      failed.push({ tenant: '(registry)', error: err });
    }

    // After a registry failure the pass stopped early: the tenants it did not reach are covered by that failure.
    const reported = new Set(failed.map((f) => f.tenant));
    const aborted = reported.has('(registry)');
    const notVisited: TenantNotVisited[] = [];
    for (const [id, state] of new Map([...before, ...after])) {
      if (visited.has(id) || reported.has(id)) continue;
      const was = before.get(id);
      if (VISITED.includes(state) || (was !== undefined && VISITED.includes(was))) {
        if (aborted) continue;
        const error = new InvalidOperation(`privacy: tenant ${id} changed state (${was ?? 'absent'} -> ${after.has(id) ? state : 'absent'}) while the per-tenant route ran; rerun it`);
        failed.push({ tenant: id, error });
      } else {
        notVisited.push({ tenant: id, state });
      }
    }
    return { failed, notVisited };
  }

  public inTenant<T>(tenant: string, fn: () => Promise<T>): Promise<T> {
    return runInTenant(tenant, fn);
  }
}
