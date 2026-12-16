import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { runAcrossTenants, runInTenant } from '@spinajs/tenancy';
import { Tenant } from '@spinajs/tenancy-orm';

import { PrivacyConfigError, privacy } from '../src/index.js';
import { Guest, Home, Member, MemberNote } from './models/tenancy.js';
import { boot, shutdown } from './support/db.js';
import { bootTenants } from './support/tenants.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

type Row = Record<string, unknown>;

// Device and Phonebook (shop.ts) are personal models no relation reaches.
const options = { allowUnreachable: true };

async function sqlite() {
  const driver = (await DI.resolve(Orm)).Connections.get('sqlite');
  if (!driver) throw new Error('no sqlite connection');
  return driver;
}

async function stored(table: string): Promise<Row[]> {
  const driver = await sqlite();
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

describe('erase of a tenant-model subject with a global outward row', function () {
  this.timeout(30_000);

  before(async () => {
    await boot({ extra: [Guest, Home], register: () => Tenant()(Guest) });
    const driver = await sqlite();
    await driver.insert().into('homes').values([{ Id: 1, Street: 'Shared 1' }]);
    for (const tenant of ['acme', 'globex']) await runInTenant(tenant, async () => await driver.insert().into('guests').values([{ Id: tenant === 'acme' ? 1 : 2, tenant_id: tenant, HomeId: 1, Name: tenant }]));
  });
  after(shutdown);

  it("is refused inside its tenant, which cannot see the other tenant's references", async () => {
    await expect(runInTenant('acme', () => privacy().erase({ type: 'guests', id: 1 }, options))).to.be.rejectedWith(PrivacyConfigError, /guests:1 is a row of the tenant model Guest and would write rows of the global models Home/);
    expect((await (await sqlite()).select<Row[]>().from('homes')).map((h) => h.Street)).to.deep.eq(['Shared 1']);
    expect((await runInTenant('acme', () => privacy().export({ type: 'guests', id: 1 }))).models.Guest).to.have.length(1);
  });
});

describe('erase and export of a tenant-model subject with a global step model', function () {
  this.timeout(30_000);

  before(async () => {
    await boot({ extra: [Member, MemberNote], register: () => Tenant()(Member) });
    const driver = await sqlite();
    for (const tenant of ['acme', 'globex']) await runInTenant(tenant, async () => await driver.insert().into('members').values([{ Id: 42, tenant_id: tenant, Email: `ann@${tenant}.example` }]));
    await driver.insert().into('member_notes').values([
      { Id: 1, MemberId: 42, Text: 'acme' },
      { Id: 2, MemberId: 42, Text: 'globex' },
    ]);
  });
  after(shutdown);

  it("refuses both inside acme, as member 42's key also names globex's member 42, and leaves globex's note", async () => {
    await expect(runInTenant('acme', () => privacy().erase({ type: 'members', id: 42 }, options))).to.be.rejectedWith(PrivacyConfigError, /members:42 is a row of the tenant model Member and would write rows of the global models MemberNote/);
    await expect(runInTenant('acme', () => privacy().export({ type: 'members', id: 42 }))).to.be.rejectedWith(PrivacyConfigError, /would read rows of the global models MemberNote/);
    expect((await (await sqlite()).select<Row[]>().from('member_notes')).map((n) => n.Text)).to.deep.eq(['acme', 'globex']);
  });
});
