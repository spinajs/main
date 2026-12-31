import { DI } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';
import type { TenantRecord, TenantRunFailure, TenantRunReport, TenantState } from './contracts.js';
import { TenantIterationAborted, TenantSwitchDenied } from './errors.js';
import { runInTenant, tenantScope } from './scope.js';
import { TenancyServices } from './services.js';

export interface ForEachTenantOptions {
  /** Tenants handled at once; default 1. */
  concurrency?: number;
  /** Default `['active']`. */
  states?: TenantState[];
}

/**
 * Runs `fn` once per tenant of the registry, each inside `runInTenant`, and reports the tenants whose `fn` rejected
 * instead of stopping at the first. Callable with no scope and from the cross-tenant scope.
 *
 * @throws TenantSwitchDenied inside a single-tenant scope
 * @throws TenantIterationAborted when the registry fails; no tenant starts after that, and the error carries the report of those that ran
 * @spinajs tenant-run tenant
 */
export async function forEachTenant(fn: (tenant: TenantRecord) => Promise<void>, options: ForEachTenantOptions = {}): Promise<TenantRunReport> {
  const concurrency = options.concurrency ?? 1;
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new InvalidArgument('forEachTenant: concurrency must be a positive integer', 'concurrency');
  }
  const scope = tenantScope();
  if (scope?.kind === 'tenant') {
    throw new TenantSwitchDenied(`forEachTenant cannot run inside tenant "${scope.tenant.id}"; leave the scope with runAcrossTenants(reason) first`);
  }

  const states = options.states ?? ['active'];
  const services = await DI.RootContainer.resolve(TenancyServices);
  // The registry may read a page ahead of the tenant it answers, so every record counts as read here.
  const read = services.settings.startRead();
  const tenants = services.registry.list({ states })[Symbol.asyncIterator]();
  const failed: TenantRunFailure[] = [];
  let total = 0;

  // One pull at a time: an iterator of a registry need not queue concurrent next() calls.
  // Once a pull or a worker failed, the others answer "done", so no tenant starts after the call is bound to reject.
  let broken: { error: unknown } | undefined;
  let turn: Promise<unknown> = Promise.resolve();
  const pull = (): Promise<IteratorResult<TenantRecord>> => {
    const result = turn.then<IteratorResult<TenantRecord>>(() => (broken ? { done: true, value: undefined } : tenants.next()));
    turn = result.catch((error: unknown) => {
      broken ??= { error };
    });
    return result;
  };

  const worker = async (): Promise<void> => {
    try {
      for (let next = await pull(); !next.done; next = await pull()) {
        const tenant = next.value;
        // A registry that ignores the filter must not get a suspended or deleted tenant visited.
        if (!states.includes(tenant.state)) continue;
        total += 1;
        try {
          services.settings.remember(tenant, read);
          await runInTenant(tenant.id, () => fn(tenant));
        } catch (error) {
          failed.push({ tenant: tenant.id, error });
        }
      }
    } catch (error) {
      broken ??= { error };
    }
  };

  await Promise.allSettled(Array.from({ length: concurrency }, () => worker()));
  const report: TenantRunReport = { total, succeeded: total - failed.length, failed };
  if (broken) throw new TenantIterationAborted(`forEachTenant stopped after ${total} tenant(s) because the registry failed; the registry error is the cause`, report, broken.error);
  return report;
}
