import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { runAcrossTenants, runInTenant } from '@spinajs/tenancy';

import { PrivacyConfigError, privacy } from '../src/index.js';
import { shutdown } from './support/db.js';
import { bootTenants } from './support/tenants.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

describe('privacy export, two tenants', function () {
  this.timeout(30_000);

  before(bootTenants);
  after(shutdown);

  it("exports inside acme only acme's rows of member 42", async () => {
    const found = await runInTenant('acme', () => privacy().export({ type: 'members', id: 42 }));
    expect(found.models.Member).to.deep.eq([{ Id: 42, tenant_id: 'acme', Email: 'ann@acme.example' }]);
    expect(found.models.Purchase).to.deep.eq([{ Id: 1, tenant_id: 'acme', MemberId: 42, ShipTo: 'Acme street 1' }]);
  });

  it('refuses a tenant-model subject outside its tenant and across tenants', async () => {
    await expect(privacy().export({ type: 'members', id: 42 })).to.be.rejectedWith(PrivacyConfigError, /members:42 is a row of the tenant model Member: export it inside its tenant/);
    await expect(runAcrossTenants('test export', () => privacy().export({ type: 'members', id: 42 }))).to.be.rejectedWith(PrivacyConfigError, /inside its tenant/);
  });

  it('refuses a global subject with tenant rows inside one tenant, and exports it across tenants', async () => {
    await expect(runInTenant('acme', () => privacy().export({ type: 'people', id: 5 }))).to.be.rejectedWith(PrivacyConfigError, /people:5 has rows in tenant models \(Ticket\); export it across tenants: runAcrossTenants/);
    const found = await runAcrossTenants('test export', () => privacy().export({ type: 'people', id: 5 }));
    expect(found.models.Ticket.map((t) => t.tenant_id)).to.have.members(['acme', 'globex']);
  });
});
