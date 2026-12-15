import { DI, Injectable } from '@spinajs/di';
import { PlacementMigrations } from '@spinajs/orm';
import type { IPlacementMigrationOutcome, IPlacementMigrationReport } from '@spinajs/orm';
import { runAcrossTenants, tenantRegistry, tenantScope } from '@spinajs/tenancy';
import type { TenantState } from '@spinajs/tenancy';

import { messageOf } from './announce.js';
import { TenantLifecycle } from './contracts.js';
import { migrationSettings } from './pending.js';

const MIGRATED_STATES: readonly TenantState[] = ['active', 'suspended'];

async function outcomeOf(lifecycle: TenantLifecycle, id: string): Promise<IPlacementMigrationOutcome> {
  try {
    const report = await lifecycle.migrate(id);
    return { placement: id, status: report.status, executed: report.executed };
  } catch (err) {
    return { placement: id, status: 'failed', executed: [], error: messageOf(err) };
  }
}

// Each tenant runs on migration connections of its own: no transaction is shared between the workers.
async function inParallel<T, R>(items: readonly T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await fn(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

/** `migrate-up --tenant <id>` and `--all-tenants <reason>`: the scope the CLI's program options set. */
@Injectable(PlacementMigrations)
export class TenantPlacementMigrations extends PlacementMigrations {
  public requested(): boolean {
    return tenantScope() !== undefined;
  }

  public async run(): Promise<IPlacementMigrationReport> {
    const scope = tenantScope();
    if (scope === undefined) return { outcomes: [] };
    const lifecycle = await DI.resolve(TenantLifecycle);
    // The lifecycle runs outside a tenant scope and enters each tenant's schema itself.
    return runAcrossTenants('migrate-up: tenant schemas', async (): Promise<IPlacementMigrationReport> => {
      if (scope.kind === 'tenant') return { outcomes: [await outcomeOf(lifecycle, scope.tenant.id)] };
      const ids: string[] = [];
      try {
        for await (const tenant of (await tenantRegistry()).list({ states: [...MIGRATED_STATES] })) ids.push(tenant.id);
      } catch (err) {
        // One unreadable row stops the run before any tenant is migrated.
        return { outcomes: [], aborted: messageOf(err) };
      }
      return { outcomes: await inParallel(ids, migrationSettings().concurrency, (id) => outcomeOf(lifecycle, id)) };
    });
  }
}
