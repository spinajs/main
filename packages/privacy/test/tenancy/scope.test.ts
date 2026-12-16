import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { DI } from '@spinajs/di';
import { ModelBase, Orm } from '@spinajs/orm';
import { runAcrossTenants, runInTenant } from '@spinajs/tenancy';
import { Tenant } from '@spinajs/tenancy-orm';

import { PersonalDataScope, PrivacyConfigError, privacy } from '../../src/index.js';
import { TenantPersonalDataScope } from '../../src/tenancy/index.js';
import { User } from '../models/shop.js';
import { Member, MemberNote } from '../models/tenancy.js';
import { boot, shutdown } from '../support/db.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

/** Row isolation without a tenant column: `TenantModels.of()` throws for it. */
class Unservable extends ModelBase<Unservable> {}

class SubMember extends Member {}

describe('TenantPersonalDataScope', function () {
  this.timeout(30000);

  afterEach(shutdown);

  it('is the PersonalDataScope once @spinajs/privacy/tenancy is imported, and the tenancy-orm refusal no longer fires', async () => {
    await boot({ scope: false });
    expect(DI.resolve(PersonalDataScope)).to.be.instanceOf(TenantPersonalDataScope);
    expect((await privacy().export({ type: 'users', id: 42 })).subject).to.eq('users:42');
  });

  it('tells tenant models from global ones, also one whose options cannot be served', async () => {
    await boot({
      scope: false,
      extra: Member,
      register: () => {
        Tenant()(Member);
        Tenant({ column: false })(Unservable);
      },
    });
    const scope = DI.resolve(PersonalDataScope);
    expect([scope.isTenantModel(Member), scope.isTenantModel(SubMember), scope.isTenantModel(User), scope.isTenantModel(Unservable)]).to.deep.eq([true, true, false, true]);
  });

  it('reads the tenant scope of @spinajs/tenancy', async () => {
    await boot({ scope: false });
    const scope = DI.resolve(PersonalDataScope);
    expect([scope.currentTenant(), scope.acrossTenants()]).to.deep.eq([undefined, false]);
    expect(await runInTenant('acme', () => Promise.resolve([scope.currentTenant(), scope.acrossTenants()]))).to.deep.eq(['acme', false]);
    expect(await runAcrossTenants('test', () => Promise.resolve(scope.acrossTenants()))).to.eq(true);
  });

  it('keeps the refusal of a tenant-model subject that reaches a global model', async () => {
    await boot({ scope: false, extra: [Member, MemberNote], register: () => Tenant()(Member) });
    const driver = (await DI.resolve(Orm)).Connections.get('sqlite');
    if (!driver) throw new Error('no sqlite connection');
    for (const tenant of ['acme', 'globex']) await runInTenant(tenant, async () => await driver.insert().into('members').values([{ Id: 42, tenant_id: tenant, Email: `ann@${tenant}.example` }]));
    await driver.insert().into('member_notes').values([{ Id: 1, MemberId: 42, Text: 'acme' }, { Id: 2, MemberId: 42, Text: 'globex' }]);
    await expect(runInTenant('acme', () => privacy().erase({ type: 'members', id: 42 }, { allowUnreachable: true }))).to.be.rejectedWith(PrivacyConfigError, /global models MemberNote/);
  });
});
