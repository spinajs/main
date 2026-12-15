import * as chai from 'chai';
import 'mocha';
import { DI } from '@spinajs/di';
import { ModelBase } from '@spinajs/orm';
import { runAcrossTenants, runInTenant } from '@spinajs/tenancy';
import { Tenant } from '@spinajs/tenancy-orm';

import { PersonalDataScope, privacy } from '../../src/index.js';
import { TenantPersonalDataScope } from '../../src/tenancy/index.js';
import { User } from '../models/shop.js';
import { Member } from '../models/tenancy.js';
import { boot, shutdown } from '../support/db.js';

const expect = chai.expect;

/** Row isolation without a tenant column: `TenantModels.of()` throws for it. */
class Unservable extends ModelBase<Unservable> {}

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
    expect([scope.isTenantModel(Member), scope.isTenantModel(User), scope.isTenantModel(Unservable)]).to.deep.eq([true, false, true]);
  });

  it('reads the tenant scope of @spinajs/tenancy', async () => {
    await boot({ scope: false });
    const scope = DI.resolve(PersonalDataScope);
    expect([scope.currentTenant(), scope.acrossTenants()]).to.deep.eq([undefined, false]);
    expect(await runInTenant('acme', () => Promise.resolve(scope.currentTenant()))).to.eq('acme');
    expect(await runAcrossTenants('test', () => Promise.resolve(scope.acrossTenants()))).to.eq(true);
  });
});
