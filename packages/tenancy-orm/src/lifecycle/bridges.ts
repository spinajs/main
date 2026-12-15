import { DI } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';

import { TenantLifecycleEvents } from './events.js';
import { tenantDataParts } from './export.js';
import type { TenantLifecycleState } from './state.js';

/** The modules this process registered its data parts and its event sink from, sorted. */
export async function lifecycleBridges(): Promise<string[]> {
  const modules = new Set((await tenantDataParts()).map((part) => part.module));
  const events = await DI.resolve(TenantLifecycleEvents);
  if (events.module !== undefined) modules.add(events.module);
  return [...modules].sort();
}

/** `state` with the bridges of this process added; the list only grows, and an empty one is not written. */
export function withBridges(state: TenantLifecycleState, here: readonly string[]): TenantLifecycleState {
  const bridges = [...new Set([...(state.bridges ?? []), ...here])].sort();
  return bridges.length === 0 ? state : { ...state, bridges };
}

/** BET7-H-R2: an export or a deletion runs only where every bridge the tenant was served with is loaded. */
export function assertBridges(id: string, operation: 'export' | 'delete', state: TenantLifecycleState, here: readonly string[]): void {
  const missing = (state.bridges ?? []).filter((module) => !here.includes(module));
  if (missing.length === 0) return;
  throw new InvalidOperation(
    `tenancy-orm: tenant "${id}" was served with ${missing.join(', ')}, which this process did not import, so its ${operation} would leave their data out; import them in this process (a file of the application's own system.dirs.cli for the spinajs CLI) and run it again`,
  );
}
