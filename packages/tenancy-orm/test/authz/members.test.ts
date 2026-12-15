import 'mocha';
import * as chai from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { AccessDenied, AuthzAdminFailure } from '@spinajs/authz';

import { TENANT_ADMIN_ROLE, TenantMembership, tenancyAuthz, tenantResource } from '../../src/authz/index.js';
import { authzStack, grant, person } from './support/stack.js';

chai.use(chaiAsPromised);
const expect = chai.expect;

describe('the members of a tenant', function () {
  this.timeout(60000);

  before(async () => {
    await authzStack();
  });

  it('lets a tenant admin add and remove a member, and nobody else', async () => {
    const admin = person('acme-admin');
    const member = person('acme-member');
    const outsider = person('outsider');
    await grant(admin, TENANT_ADMIN_ROLE, tenantResource('acme'));
    const authz = await tenancyAuthz();
    const members = new TenantMembership();

    await members.add(admin, 'acme', member);
    expect(await authz.can(member, 'tenant:enter', tenantResource('acme'))).to.eq(true);
    await expect(members.add(outsider, 'acme', person('x'))).to.be.rejectedWith(AuthzAdminFailure);
    await expect(members.remove(outsider, 'acme', member)).to.be.rejectedWith(AccessDenied);

    // An admin of acme manages no other tenant.
    await expect(members.add(admin, 'globex', person('y'))).to.be.rejectedWith(AuthzAdminFailure);
    await expect(members.remove(admin, 'globex', member)).to.be.rejectedWith(AccessDenied);

    await members.remove(admin, 'acme', member);
    expect(await authz.can(member, 'tenant:enter', tenantResource('acme'))).to.eq(false);
  });
});
