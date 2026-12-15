import * as chai from 'chai';
import 'mocha';
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { runAcrossTenants, runInTenant } from '@spinajs/tenancy';
import { Tenant } from '@spinajs/tenancy-orm';

import { privacy } from '../src/index.js';
import { Member, Purchase } from './models/tenancy.js';
import { boot, shutdown } from './support/db.js';

const expect = chai.expect;

const SEED: Record<string, Record<string, unknown>[]> = {
  members: [
    { Id: 42, tenant_id: 'acme', Email: 'ann@acme.example' },
    { Id: 42, tenant_id: 'globex', Email: 'ann@globex.example' },
  ],
  purchases: [
    { Id: 1, tenant_id: 'acme', MemberId: 42, ShipTo: 'Acme street 1' },
    { Id: 2, tenant_id: 'globex', MemberId: 42, ShipTo: 'Globex road 2' },
  ],
};

describe('privacy export, two tenants', function () {
  this.timeout(30_000);

  before(async () => {
    await boot({
      extra: [Member, Purchase],
      // Inside the app: its dispose drops the tenant declarations again.
      register: () => {
        Tenant()(Member);
        Tenant()(Purchase);
      },
    });
    const driver = (await DI.resolve(Orm)).Connections.get('sqlite');
    if (!driver) throw new Error('no sqlite connection');
    for (const tenant of ['acme', 'globex']) {
      await runInTenant(tenant, async () => {
        for (const [table, rows] of Object.entries(SEED)) await driver.insert().into(table).values(rows.filter((r) => r.tenant_id === tenant));
      });
    }
  });

  after(shutdown);

  it("exports inside acme only acme's rows of member 42", async () => {
    const found = await runInTenant('acme', () => privacy().export({ type: 'members', id: 42 }));
    expect(found.models.Member).to.deep.eq([{ Id: 42, tenant_id: 'acme', Email: 'ann@acme.example' }]);
    expect(found.models.Purchase).to.deep.eq([{ Id: 1, tenant_id: 'acme', MemberId: 42, ShipTo: 'Acme street 1' }]);
  });

  it('holds both tenants\' rows only when run across tenants', async () => {
    const found = await runAcrossTenants('test export', () => privacy().export({ type: 'members', id: 42 }));
    expect(found.models.Purchase.map((p) => p.tenant_id)).to.have.members(['acme', 'globex']);
  });
});
