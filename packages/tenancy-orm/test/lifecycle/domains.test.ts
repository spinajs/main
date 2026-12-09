import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { InvalidArgument, InvalidOperation, ResourceDuplicated } from '@spinajs/exceptions';
import type { TestApp } from '@spinajs/testing';
import { tenantRegistry } from '@spinajs/tenancy';

import { TenantDomainService } from '../../src/index.js';
import { clearTenants, seedTenant } from '../support/tenants.js';
import { bootRowApp } from './support/app.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

describe('the domains of a tenant', function () {
  this.timeout(30_000);
  let app: TestApp;
  let domains: TenantDomainService;

  before(async () => {
    app = await bootRowApp();
    domains = await app.resolve(TenantDomainService);
  });

  after(async () => {
    await app?.dispose();
  });

  beforeEach(async () => {
    await clearTenants();
  });

  it('changes them: lower-cased, once each, each free', async () => {
    await seedTenant({ id: 'acme' });
    await seedTenant({ id: 'globex', domains: ['globex.example'] });
    await seedTenant({ id: 'gone', state: 'deleting' });

    expect((await domains.set('acme', ['Shop.Acme.example', 'shop.acme.example'])).domains).to.deep.eq(['shop.acme.example']);
    expect((await (await tenantRegistry()).find({ domain: 'shop.acme.example' }))?.id).to.eq('acme');
    await expect(domains.set('acme', ['globex.example'])).to.be.rejectedWith(ResourceDuplicated, 'the domain "globex.example" belongs to tenant "globex"');
    await expect(domains.set('acme', ['not a host'])).to.be.rejectedWith(InvalidArgument, 'is not a host name');
    await expect(domains.set('gone', ['gone.example'])).to.be.rejectedWith(InvalidOperation, 'its domains are not changed any more');
  });
});
