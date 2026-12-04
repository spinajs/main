import 'mocha';
import { expect } from 'chai';

import { AuthzAdminFailure, GLOBAL, SYSTEM } from '@spinajs/authz';
import type { ResourceRef } from '@spinajs/authz';

import { TENANT_MEMBER_ROLE, tenantResource } from '../../src/authz/index.js';
import { authzStack, run } from './support/stack.js';

type SetRef = { readonly role: string; readonly scope: ResourceRef };

const membersOf = (tenant: string): SetRef => ({ role: TENANT_MEMBER_ROLE, scope: tenantResource(tenant) });
const SUPPORT: SetRef = { role: 'test.support', scope: GLOBAL };
const grantSet = (set: SetRef, role: string, scope: ResourceRef): Promise<void> => run([{ kind: 'assignment.grant', subject: { set }, role, scope }], SYSTEM);
const codeOf = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => 'granted',
    (e: unknown) => (e instanceof AuthzAdminFailure ? e.code : e),
  );

describe('subject sets stay inside their tenant (authz.rbac.setsWithin)', function () {
  this.timeout(60000);

  before(async () => {
    await authzStack();
  });

  it('lets the members of acme hold a role in acme', async () => {
    expect(await codeOf(grantSet(membersOf('acme'), 'test.reviewer', tenantResource('acme')))).to.eq('granted');
  });

  it('lets a set outside every tenant hold a role in a tenant', async () => {
    expect(await codeOf(grantSet(SUPPORT, 'test.reviewer', tenantResource('globex')))).to.eq('granted');
  });

  it('refuses the members of acme a role in globex, also for SYSTEM', async () => {
    expect(await codeOf(grantSet(membersOf('acme'), 'test.reviewer', tenantResource('globex')))).to.eq('forbidden');
  });

  it('refuses them a role outside every tenant, which would carry them into all', async () => {
    expect(await codeOf(grantSet(membersOf('acme'), 'test.support', GLOBAL))).to.eq('forbidden');
  });
});
