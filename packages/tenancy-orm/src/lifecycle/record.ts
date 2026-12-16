import { DI } from '@spinajs/di';
import { ConcurrencyConflict, InvalidOperation } from '@spinajs/exceptions';
import { Orm } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { TenantUnavailable, isTenantId } from '@spinajs/tenancy';
import type { TenantState } from '@spinajs/tenancy';

import { TENANCY_CONNECTION, TENANTS_TABLE } from '../connection.js';
import { TENANT_MODEL } from '../models/TenantModel.js';
import type { TenantModel } from '../models/TenantModel.js';
import type { TenantLifecycleState } from './state.js';

export const iso = (ms: number): string => new Date(ms).toISOString();

/** The tenant table's connection, never a tenant's own one. */
export async function tenancyDriver(): Promise<OrmDriver> {
  return tenancyDriverOf(await DI.resolve(Orm));
}

export function tenancyDriverOf(orm: Orm): OrmDriver {
  const driver = orm.Connections.get(TENANCY_CONNECTION);
  if (!driver) throw new InvalidOperation(`tenancy-orm: no connection answers to "${TENANCY_CONNECTION}" (db.Aliases.tenancy)`);
  return driver;
}

/** The row of tenant `id`, read past every cache. */
export async function requireRow(id: string): Promise<TenantModel> {
  const row = isTenantId(id) ? await DI.resolve(TENANT_MODEL).where('id', id).first() : undefined;
  if (!row) throw new TenantUnavailable('unknown', `tenancy-orm: no tenant "${id}"`);
  return row;
}

/** True when the stored `lifecycle` text of `id` is JSON in a form other than the one JSON.stringify gives. */
export async function lifecycleTextIsForeign(id: string): Promise<boolean> {
  const rows: unknown = await (await tenancyDriver()).select().from(TENANTS_TABLE).columns(['lifecycle']).where('id', id);
  const first: unknown = Array.isArray(rows) ? rows[0] : undefined;
  const text: unknown = first !== null && typeof first === 'object' && 'lifecycle' in first ? first.lifecycle : undefined;
  if (typeof text !== 'string') return false;
  try {
    return JSON.stringify(JSON.parse(text)) !== text;
  } catch {
    return false;
  }
}

/**
 * Throws the refusal that names why a move from `from` (suspended or provisioning) to active wrote nothing, when one
 * applies; `current` is the row read after it.
 */
export async function refuseOvertakenActivation(current: TenantModel, from: TenantState): Promise<void> {
  const resume = from === 'suspended';
  if (current.lifecycleRecord().operation?.kind === 'delete') {
    throw new ConcurrencyConflict(`tenancy-orm: the deletion of tenant "${current.id}" started while it was ${resume ? 'resumed' : 'activated'}; the deletion goes on and the tenant stays ${from}`);
  }
  // A record written past tenancy-orm in another JSON form never equals the statement's value, so no retry helps.
  if (await lifecycleTextIsForeign(current.id)) {
    throw new InvalidOperation(`tenancy-orm: the lifecycle record of tenant "${current.id}" is not in the form tenancy-orm writes, so a ${resume ? 'resume' : 'move to active'} cannot compare it; write it back as compact JSON (the form JSON.stringify gives) while no lifecycle operation holds the tenant, then ${resume ? 'resume it' : 'move it again'}`);
  }
}

const rowsAffected = (result: unknown): number =>
  result !== null && typeof result === 'object' && 'RowsAffected' in result && typeof result.RowsAffected === 'number' ? result.RowsAffected : 0;

/**
 * Writes the lifecycle record of `id` while the lease whose conditions `fence` holds is held. The record is read,
 * changed and written whole, so a writer without the lease would undo what the holder wrote.
 */
export async function writeLifecycle(id: string, state: TenantLifecycleState, fence: Readonly<Record<string, unknown>>): Promise<void> {
  const driver = await tenancyDriver();
  const result: unknown = await driver.update().in(TENANTS_TABLE).update({ lifecycle: JSON.stringify(state) }).where(fence);
  if (rowsAffected(result) !== 1) {
    throw new ConcurrencyConflict(`tenancy-orm: tenant "${id}" was taken over by another lifecycle operation`);
  }
}
