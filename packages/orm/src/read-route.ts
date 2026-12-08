import { AsyncLocalStorage } from 'node:async_hooks';
import type { OrmDriver } from './driver.js';

interface ReadRoute {
  readonly read: OrmDriver;
  /** The rows came from a select that asked for the committed rows (`onPrimary()`, a row lock). */
  readonly committed: boolean;
}

const ROUTES = new AsyncLocalStorage<ReadonlyMap<OrmDriver, ReadRoute>>();

/** Runs `fn` with the selects on `primary` sent to `read`: the relation loads of rows that `read` returned. */
export function withReadRoute<R>(primary: OrmDriver, read: OrmDriver, fn: () => R, committed = false): R {
  const routes = new Map<OrmDriver, ReadRoute>(ROUTES.getStore() ?? []);
  routes.set(primary, { read, committed: committed || (routes.get(primary)?.committed ?? false) });
  return ROUTES.run(routes, fn);
}

/** The connection that returned the rows whose relations are loading, for a select on `primary`. */
export function readRouteOf(primary: OrmDriver): OrmDriver | undefined {
  return ROUTES.getStore()?.get(primary)?.read;
}

/** Whether the rows whose relations are loading came from a select that asked for the committed rows. */
export function loadsForCommittedRead(primary: OrmDriver): boolean {
  return ROUTES.getStore()?.get(primary)?.committed ?? false;
}
