import { readFileSync, writeFileSync } from 'node:fs';
import type { Socket as ClientSocket } from 'socket.io-client';
import { Injectable } from '@spinajs/di';
import { SYSTEM_EVENTS, WIRE_EVENTS } from '@spinajs/http-socket';
import type { DisconnectNotice } from '@spinajs/http-socket';
import { ListedTenantRegistry, TENANT_STATES, TenantRegistry, tenantRecord } from '@spinajs/tenancy';
import type { TenantRecord, TenantState } from '@spinajs/tenancy';
import { TenantSocketSweep } from '../../src/socket-sweep.js';

/** A sweep that does not run on its own within a test: a socket that ends was ended by the bus. */
export class IdleTenantSocketSweep extends TenantSocketSweep {
  protected override readonly periodMs = 3_600_000;
}

/** A sweep every 25 ms: a socket that ends without a change and without a call of sweep() was ended by the timer. */
export class BusyTenantSocketSweep extends TenantSocketSweep {
  protected override readonly periodMs = 25;
}

export interface ListedTenant {
  readonly id: string;
  readonly state: TenantState;
}

export const field = (message: unknown, key: string): unknown => (message !== null && typeof message === 'object' ? Reflect.get(message, key) : undefined);

const isListed = (value: unknown): value is ListedTenant => typeof field(value, 'id') === 'string' && TENANT_STATES.some((state) => state === field(value, 'state'));

/** The tenants of the JSON file `TENANT_SOCKETS_FILE`, read on every lookup: one registry for two processes. */
@Injectable(TenantRegistry)
export class FileTenantRegistry extends ListedTenantRegistry {
  protected records(): readonly TenantRecord[] {
    const listed: unknown = JSON.parse(readFileSync(process.env.TENANT_SOCKETS_FILE ?? '', 'utf8'));
    return Array.isArray(listed) ? listed.filter(isListed).map((tenant) => tenantRecord({ id: tenant.id, state: tenant.state })) : [];
  }
}

export function writeTenants(file: string, tenants: readonly ListedTenant[]): void {
  writeFileSync(file, JSON.stringify(tenants));
}

/** The `sys.disconnect` notice the server sends before it closes `socket`; rejects when none comes within `ms`. */
export function disconnectNotice(socket: ClientSocket, ms: number): Promise<DisconnectNotice> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no disconnect notice within ${ms} ms`)), ms);
    socket.on(WIRE_EVENTS.event, (frame: unknown) => {
      const reason = field(field(frame, 'payload'), 'reason');
      if (field(frame, 'name') !== SYSTEM_EVENTS.disconnect || typeof reason !== 'string') return;
      clearTimeout(timer);
      resolve({ reason });
    });
  });
}
