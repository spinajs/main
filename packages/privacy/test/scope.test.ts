import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import 'mocha';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { ModelBase } from '@spinajs/orm';
import { Tenant } from '@spinajs/tenancy-orm';

import { NoPersonalDataScope, PersonalDataScope, PrivacyConfigError, privacy } from '../src/index.js';
import { tenantScopeCheck } from '../src/scope.js';
import { boot, shutdown } from './support/db.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

/** As in a bundled server: tenancy-orm cannot be resolved from privacy. */
class BundledScope extends NoPersonalDataScope {
  protected tenancyOrmResolvable(): boolean {
    return false;
  }
}

// The default scope, registered last: a test file that imports the tenancy subpath registered TenantPersonalDataScope after it.
class DefaultScope extends NoPersonalDataScope {}

class Unmapped extends ModelBase<Unmapped> {}

const refusal = /@spinajs\/tenancy-orm is installed: import @spinajs\/privacy\/tenancy so privacy can tell tenant models apart/;
const options = { allowUnreachable: true };

describe('the default PersonalDataScope with tenancy-orm present', function () {
  this.timeout(30000);

  afterEach(shutdown);

  it('refuses erase and export while tenancy-orm can be resolved', async () => {
    await boot({ scope: false, register: (c: IContainer) => c.register(DefaultScope).as(PersonalDataScope) });
    expect(DI.resolve(PersonalDataScope)).to.be.instanceOf(NoPersonalDataScope);
    await expect(privacy().erase({ type: 'users', id: 42 }, options)).to.be.rejectedWith(PrivacyConfigError, refusal);
    await expect(privacy().export({ type: 'users', id: 42 })).to.be.rejectedWith(PrivacyConfigError, refusal);
  });

  it('refuses them in a bundle when tenancy-orm declared tenant models', async () => {
    await boot({
      scope: false,
      register: (c: IContainer) => {
        c.register(BundledScope).as(PersonalDataScope);
        Tenant()(Unmapped);
      },
    });
    await expect(privacy().erase({ type: 'users', id: 42 }, options)).to.be.rejectedWith(PrivacyConfigError, refusal);
    await expect(privacy().export({ type: 'users', id: 42 })).to.be.rejectedWith(PrivacyConfigError, refusal);
  });

  it('lets them run without tenancy-orm', async () => {
    await boot({ scope: false, register: (c: IContainer) => c.register(BundledScope).as(PersonalDataScope) });
    expect((await privacy().export({ type: 'users', id: 42 })).subject).to.eq('users:42');
  });
});

/** A scope that reports a tenant while running across tenants. */
class TenantAndAll extends PersonalDataScope {
  public isTenantModel(): boolean {
    return true;
  }

  public currentTenant(): string | undefined {
    return 'acme';
  }

  public acrossTenants(): boolean {
    return true;
  }
}

describe('tenantScopeCheck', () => {
  it('refuses a tenant-model subject across tenants even when a tenant is reported', () => {
    expect(() => tenantScopeCheck(new TenantAndAll(), 'erase', 'members:42', { id: 'Unmapped', model: Unmapped }, [])).to.throw(PrivacyConfigError, /erase it inside its tenant/);
  });
});
