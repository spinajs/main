import { DI, Injectable } from '@spinajs/di';
import { ConcurrencyConflict } from '@spinajs/exceptions';
import { TenantUnavailable, isTenantId } from '@spinajs/tenancy';
import type { TenantRecord, TenantState } from '@spinajs/tenancy';
import { DateTime } from 'luxon';

import { announce } from './lifecycle/announce.js';
import { TenantStateConflict } from './lifecycle/contracts.js';
import { refuseOvertakenActivation } from './lifecycle/record.js';
import { TENANT_MODEL } from './models/TenantModel.js';
import type { TenantModel } from './models/TenantModel.js';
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
    if (!canTransition(from, to)) throw new TenantStateConflict(`tenancy-orm: tenant "${id}" cannot go from ${from} to ${to}`);
    if (to === 'active') {
      // The record as read is a condition too, so a deletion that recorded itself meanwhile wins (resume()'s statement from suspended).
      if (!(await (from === 'suspended' ? row.writeSuspension('active', null) : row.writeActivation()))) {
        await refuseOvertakenActivation(await this.current(id), from);
        throw new ConcurrencyConflict(`tenancy-orm: tenant "${id}" left state ${from} or had its lifecycle record rewritten while it was moved to active`);
      }
    } else {
      // The old state is part of the condition: of two concurrent moves from one state, one changes the row.
      const result = await DI.resolve(TENANT_MODEL).update({ state: to, updated_at: DateTime.utc() }).where('id', id).where('state', from);
      if (result.RowsAffected !== 1) throw new ConcurrencyConflict(`tenancy-orm: tenant "${id}" left state ${from} while it was moved to ${to}`);
    }
    // DbTenantRegistry is read through the registry caches of @spinajs/tenancy; without this they keep the old state for tenancy.registryCacheMs.
    await announce(row.id);
    return (await this.current(id)).toRecord();
  }

  protected async current(id: string): Promise<TenantModel> {
    // MySQL and MSSQL would find `t1` for `t1 `, and the cache would then be invalidated for the wrong key.
    const row = isTenantId(id) ? await DI.resolve(TENANT_MODEL).where('id', id).first() : undefined;
    if (!row) throw new TenantUnavailable('unknown', `tenancy-orm: no tenant "${id}"`);
    return row;
  }
}
