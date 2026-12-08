import { AssertionError } from 'node:assert';
import * as fc from 'fast-check';
import { runInTenant } from '@spinajs/tenancy';

import { checkOptions } from './options.js';
import type { IsolationOperationKind, TenantIsolationOptions, TenantIsolationReport } from './options.js';
import { perform } from './operations.js';
import { changedRows, plant, reset, snapshot } from './snapshot.js';
import { worldArbitrary } from './world.js';

function check(condition: boolean, message: () => string): void {
  if (!condition) throw new AssertionError({ message: message() });
}

/**
 * A fast-check property: for random rows per tenant, random cross-tenant links planted past the query middlewares and
 * a random list of operations, every operation run inside tenant A returns no row of tenant B, at the top level or in a
 * populated relation, and leaves every row of B as it was. An operation that throws counts as refused, not failed.
 */
export async function tenantIsolation(options: TenantIsolationOptions): Promise<TenantIsolationReport> {
  const checked = checkOptions(options);
  const [a, b] = checked.tenants;
  const refused = new Map<IsolationOperationKind, string>();
  const within = <T>(run: () => Promise<T>): Promise<T> => (options.within === undefined ? run() : options.within(run));
  let runs = 0;

  // fc.check rather than fc.assert: the failure keeps the AssertionError message of the predicate at the top.
  const details = await fc.check(
    fc.asyncProperty(worldArbitrary(checked.operations, checked.models.length), async (world) => {
      runs++;
      await reset(checked.models);
      await runInTenant(a, () => options.rows(a, world.sizes[0]));
      await runInTenant(b, () => options.rows(b, world.sizes[1]));
      await plant(world, checked.models, await snapshot(checked.models), checked.tenants);
      for (const operation of world.operations) {
        const before = await snapshot(checked.models);
        const outcome = await runInTenant(a, () => within(() => perform(operation, checked.models, before, a, b)));
        if (outcome.refused !== undefined && !refused.has(operation.kind)) refused.set(operation.kind, outcome.refused);
        const what = () => `\noperation: ${JSON.stringify(operation)}`;
        check(outcome.leaked.length === 0, () => `${operation.kind} in ${a} returned rows of ${b}: ${outcome.leaked.join(', ')}${what()}`);
        check(outcome.mismatch === undefined, () => `${operation.kind} in ${a} ${outcome.mismatch}${what()}`);
        const changed = changedRows(before, await snapshot(checked.models), b);
        check(changed.length === 0, () => `${operation.kind} in ${a} changed rows of ${b}: ${changed.join(', ')}${what()}`);
      }
    }),
    { numRuns: checked.numRuns, ...(options.seed === undefined ? {} : { seed: options.seed }) },
  );

  if (details.failed) {
    const cause = details.errorInstance;
    throw new AssertionError({ message: `tenantIsolation: ${cause instanceof Error ? cause.message : String(cause)}\nreplay with { seed: ${details.seed} }` });
  }
  return { runs, refused };
}
