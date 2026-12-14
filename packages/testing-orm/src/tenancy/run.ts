import { AssertionError } from 'node:assert';
import * as fc from 'fast-check';
import { runInTenant } from '@spinajs/tenancy';

import { checkOptions } from './options.js';
import type { IsolationOperationKind, TenantIsolationOptions, TenantIsolationReport } from './options.js';
import { perform } from './operations.js';
import { changedRows, plant, reset, rowsOf, snapshot, withUniqueIndexes } from './snapshot.js';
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
  const models = await withUniqueIndexes(checked.models);
  const [a, b] = checked.tenants;
  const refused = new Map<IsolationOperationKind, string[]>();
  const ran = new Map<IsolationOperationKind, number>();
  const within = <T>(run: () => Promise<T>): Promise<T> => (options.within === undefined ? run() : options.within(run));
  let runs = 0;

  const property = fc.asyncProperty(worldArbitrary(checked.operations, models.length), async (world) => {
    runs++;
    await reset(models);
    await runInTenant(a, () => options.rows(a, world.sizes[0]));
    await runInTenant(b, () => options.rows(b, world.sizes[1]));
    const seeded = await snapshot(models);
    // Without a row of B every operation on the model is skipped: a wrong column or tenant id would pass unchecked.
    for (const m of models) {
      check(rowsOf(seeded, m.table, b).length > 0, () => `rows(${b}, ${world.sizes[1]}) wrote no row of ${m.table} whose ${m.column} is '${b}'`);
    }
    await plant(world, models, seeded, checked.tenants);
    let before = await snapshot(models);
    for (const operation of world.operations) {
      const outcome = await runInTenant(a, () => within(() => perform(operation, models, before, a, b)));
      if (outcome.ran) ran.set(operation.kind, (ran.get(operation.kind) ?? 0) + 1);
      const errors = refused.get(operation.kind) ?? [];
      if (outcome.refused !== undefined && !errors.includes(outcome.refused)) refused.set(operation.kind, [...errors, outcome.refused]);
      const what = () => `\noperation: ${JSON.stringify(operation)}`;
      check(outcome.leaked.length === 0, () => `${operation.kind} in ${a} returned rows of ${b}: ${outcome.leaked.join(', ')}${what()}`);
      check(outcome.mismatch === undefined, () => `${operation.kind} in ${a} ${outcome.mismatch}${what()}`);
      const after = await snapshot(models);
      const changed = changedRows(before, after, b);
      check(changed.length === 0, () => `${operation.kind} in ${a} changed rows of ${b}: ${changed.join(', ')}${what()}`);
      before = after;
    }
  });

  // fc.check rather than fc.assert: the failure keeps the AssertionError message of the predicate at the top.
  const details = await fc.check(property, { numRuns: checked.numRuns, ...(options.seed === undefined ? {} : { seed: options.seed }) }).finally(() => reset(models));

  if (details.failed) {
    const cause = details.errorInstance;
    throw new AssertionError({ message: `tenantIsolation: ${cause instanceof Error ? cause.message : String(cause)}\nreplay with { seed: ${details.seed} }` });
  }
  return { runs, refused, ran };
}
