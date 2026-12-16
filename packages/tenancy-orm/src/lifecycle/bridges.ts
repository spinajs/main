import { DI } from '@spinajs/di';
import { InvalidArgument, InvalidOperation } from '@spinajs/exceptions';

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

/**
 * BET7-H-R2 and READ-H-4: an export or a deletion runs only where every bridge the tenant was served with is loaded:
 * the modules on its row and every module this installation recorded (`known`), less those the operator leaves.
 */
export function assertBridges(id: string, operation: 'export' | 'delete', state: TenantLifecycleState, here: readonly string[], known: readonly string[], leave: readonly string[] = []): void {
  const required = new Set([...(state.bridges ?? []), ...known]);
  const missing = [...required].filter((module) => !here.includes(module) && !leave.includes(module)).sort();
  if (missing.length === 0) return;
  throw new InvalidOperation(
    `tenancy-orm: tenant "${id}" was served with ${missing.join(', ')}, which this process did not import, so its ${operation} would leave their data out; import them in this process (for the spinajs CLI: a file of the application's own system.dirs.cli, and the manifest built again after adding it) and run it again${operation === 'delete' ? '; a bridge the application no longer has is named with leaveBridges (tenant:delete --leave-bridge <module>)' : ''}`,
  );
}

/** The bridges a deletion may leave: each one required and missing here; any other name is a mistake. */
export function checkLeftBridges(id: string, state: TenantLifecycleState, here: readonly string[], known: readonly string[], leave: readonly string[]): string[] {
  const required = new Set([...(state.bridges ?? []), ...known]);
  for (const module of leave) {
    if (here.includes(module)) throw new InvalidArgument(`tenancy-orm: ${module} is imported in this process, so the deletion of tenant "${id}" runs it; it is not left`, 'leaveBridges');
    if (!required.has(module)) throw new InvalidArgument(`tenancy-orm: tenant "${id}" was not served with ${module}; leave only a bridge the refusal names`, 'leaveBridges');
  }
  return [...new Set(leave)].sort();
}
