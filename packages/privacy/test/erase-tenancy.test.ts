import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { runAcrossTenants, runInTenant } from '@spinajs/tenancy';

import { PrivacyConfigError, privacy } from '../src/index.js';
import { shutdown } from './support/db.js';
import { bootTenants } from './support/tenants.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

type Row = Record<string, unknown>;

// Device and Phonebook (shop.ts) are personal models no relation reaches.
const options = { allowUnreachable: true };

async function stored(table: string): Promise<Row[]> {
  const driver = (await DI.resolve(Orm)).Connections.get('sqlite');
  if (!driver) throw new Error('no sqlite connection');
  return runAcrossTenants('test read', async () => await driver.select<Row[]>().from(table).orderBy('tenant_id'));
}

describe('erase, two tenants', function () {
  this.timeout(30_000);

  beforeEach(bootTenants);
  afterEach(shutdown);

  it("erases a tenant-model subject inside its tenant and leaves the other tenant's row of the same id", async () => {
    await runInTenant('acme', () => privacy().erase({ type: 'members', id: 42 }, options));
    expect((await stored('members')).map((m) => [m.tenant_id, m.Email])).to.deep.eq([
      ['acme', null],
      ['globex', 'ann@globex.example'],
    ]);
    expect((await stored('purchases')).map((p) => [p.tenant_id, p.ShipTo])).to.deep.eq([
      ['acme', null],
      ['globex', 'Globex road 2'],
    ]);
  });

  it('refuses a tenant-model subject outside a tenant scope and across tenants', async () => {
    await expect(privacy().erase({ type: 'members', id: 42 }, options)).to.be.rejectedWith(PrivacyConfigError, /members:42 is a row of the tenant model Member: erase it inside its tenant/);
    await expect(runAcrossTenants('test', () => privacy().erase({ type: 'members', id: 42 }, options))).to.be.rejectedWith(PrivacyConfigError, /inside its tenant/);
    expect((await stored('members')).map((m) => m.Email)).to.deep.eq(['ann@acme.example', 'ann@globex.example']);
  });

  it('refuses a global subject with tenant rows inside one tenant, and erases both tenants across tenants', async () => {
    await expect(runInTenant('acme', () => privacy().erase({ type: 'people', id: 5 }, options))).to.be.rejectedWith(PrivacyConfigError, /people:5 has rows in tenant models \(Ticket\); erase it across tenants: runAcrossTenants\(reason\)/);
    expect((await stored('tickets')).map((t) => t.Note)).to.deep.eq(['acme ticket', 'globex ticket']);
    const report = await runAcrossTenants('erasure request 17', () => privacy().erase({ type: 'people', id: 5 }, options));
    expect(report.scope).to.deep.eq({ acrossTenants: true });
    expect((await stored('tickets')).map((t) => t.Note)).to.deep.eq([null, null]);
  });
});
