import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { runInTenant } from '@spinajs/tenancy';
import { Tenant } from '@spinajs/tenancy-orm';

import { Member, Person, Purchase, Ticket } from '../models/tenancy.js';
import { boot } from './db.js';

type Row = Record<string, unknown>;

/** Member 42 in `acme` and in `globex`, each with a purchase; global person 5 with a ticket in each tenant. */
export const TENANT_SEED: Record<string, Row[]> = {
  members: [
    { Id: 42, tenant_id: 'acme', Email: 'ann@acme.example' },
    { Id: 42, tenant_id: 'globex', Email: 'ann@globex.example' },
  ],
  purchases: [
    { Id: 1, tenant_id: 'acme', MemberId: 42, ShipTo: 'Acme street 1' },
    { Id: 2, tenant_id: 'globex', MemberId: 42, ShipTo: 'Globex road 2' },
  ],
  tickets: [
    { Id: 1, tenant_id: 'acme', PersonId: 5, Note: 'acme ticket' },
    { Id: 2, tenant_id: 'globex', PersonId: 5, Note: 'globex ticket' },
  ],
};

/** `before(bootTenants)` must stay possible: mocha passes `done` to a hook that declares a parameter. */
export const bootTenants = (): Promise<void> => bootTenantsWith();

export async function bootTenantsWith(config?: Readonly<Record<string, unknown>>): Promise<void> {
  await boot({
    config,
    extra: [Member, Purchase, Person, Ticket],
    // Inside the app: its dispose drops the tenant declarations again.
    register: () => {
      for (const model of [Member, Purchase, Ticket]) Tenant()(model);
    },
  });
  const driver = (await DI.resolve(Orm)).Connections.get('sqlite');
  if (!driver) throw new Error('no sqlite connection');
  await driver.insert().into('people').values([{ Id: 5, Name: 'Pat' }]);
  for (const tenant of ['acme', 'globex']) {
    await runInTenant(tenant, async () => {
      for (const [table, rows] of Object.entries(TENANT_SEED)) await driver.insert().into(table).values(rows.filter((r) => r.tenant_id === tenant));
    });
  }
}
