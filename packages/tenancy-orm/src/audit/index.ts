import { audit } from '@spinajs/audit';
import { Injectable } from '@spinajs/di';

import { TenantLifecycleEvents } from '../lifecycle/events.js';
import type { TenantLifecycleEvent } from '../lifecycle/events.js';

/** Writes every lifecycle event to the audit trail, confirmed: a trail that refuses it fails the operation (TL-7). */
@Injectable(TenantLifecycleEvents)
export class AuditTenantLifecycleEvents extends TenantLifecycleEvents {
  public override readonly module = '@spinajs/tenancy-orm/audit';

  public async record(event: TenantLifecycleEvent): Promise<void> {
    const data = { ...(event.reason === undefined ? {} : { reason: event.reason }), ...(event.data ?? {}) };
    await audit().record({ kind: 'action', action: event.action, subject: { type: 'tenant', id: event.tenant }, outcome: event.outcome, data }, { mode: 'confirmed', onFailure: 'reject' });
  }
}
