import { Injectable } from '@spinajs/di';
import { ConcurrencyConflict, InvalidOperation } from '@spinajs/exceptions';
import { TenantUnavailable, isTenantId } from '@spinajs/tenancy';
import type { TenantRecord, TenantState } from '@spinajs/tenancy';
import { DateTime } from 'luxon';

import { announce } from './lifecycle/announce.js';
import { lifecycleTextIsForeign } from './lifecycle/record.js';
import { TenantModel } from './models/TenantModel.js';
import { toTenantRecord } from './records.js';
import { canTransition } from './state-machine.js';

/** Moves a tenant from one state to the next; `nextStates` says which steps exist. */
@Injectable()
export class TenantStateService {
  /**
   * A row the registry cannot read is still moved, so that a broken tenant can be suspended or deleted; the call then
   * throws `InvalidOperation` when it reads the moved row back.
   */
  public async transition(id: string, to: TenantState): Promise<TenantRecord> {
    const row = await this.current(id);
    const from = row.state;
    if (!canTransition(from, to)) throw new InvalidOperation(`tenancy-orm: tenant "${id}" cannot go from ${from} to ${to}`);
    if (to === 'active') row.assertDeletionNotStarted();
    // The old state is part of the condition: of two concurrent moves from one state, one changes the row.
    const query = TenantModel.update({ state: to, ...(to === 'active' ? { suspension: null } : {}), updated_at: DateTime.utc() }).where('id', id).where('state', from);
    const resuming = from === 'suspended' && to === 'active';
    // As in resume(): a deletion writes its record under its lease while the tenant is still suspended, so the record as read is a condition too.
    if (resuming) {
      if (row.lifecycle === null || row.lifecycle === undefined) query.whereNull('lifecycle');
      else query.where('lifecycle', row.lifecycle);
    }
    const result = await query;
    if (result.RowsAffected !== 1) {
      if (resuming && (await this.current(id)).lifecycleRecord().operation?.kind === 'delete') {
        throw new ConcurrencyConflict(`tenancy-orm: the deletion of tenant "${id}" started while it was resumed; the deletion goes on and the tenant stays suspended`);
      }
      if (resuming && (await lifecycleTextIsForeign(id))) {
        throw new InvalidOperation(`tenancy-orm: the lifecycle record of tenant "${id}" is not in the form tenancy-orm writes, so a move to active cannot compare it; write it back as compact JSON (the form JSON.stringify gives) while no lifecycle operation holds the tenant, then move it again`);
      }
      const rewritten = resuming ? ' or had its lifecycle record rewritten' : '';
      throw new ConcurrencyConflict(`tenancy-orm: tenant "${id}" left state ${from}${rewritten} while it was moved to ${to}`);
    }
    // DbTenantRegistry is read through the registry caches of @spinajs/tenancy; without this they keep the old state for tenancy.registryCacheMs.
    await announce(row.id);
    return toTenantRecord(await this.current(id));
  }

  protected async current(id: string): Promise<TenantModel> {
    // MySQL and MSSQL would find `t1` for `t1 `, and the cache would then be invalidated for the wrong key.
    const row = isTenantId(id) ? await TenantModel.where('id', id).first() : undefined;
    if (!row) throw new TenantUnavailable('unknown', `tenancy-orm: no tenant "${id}"`);
    return row;
  }
}
