import * as chai from 'chai';
import 'mocha';
import { AUTHZ_CONFIGURATION_SCHEMA } from '@spinajs/authz';
import { bootConfiguration } from '@spinajs/authz-testing';

import shippedAdmin from '../../src/config/admin.js';
import { AUTHZ_RBAC_CONFIGURATION_SCHEMA, AUTHZ_RBAC_GUARD_CONFIGURATION_SCHEMA, AUTHZ_TOKEN_CONFIGURATION_SCHEMA } from '../../src/index.js';

const expect = chai.expect;

describe('authz-rbac configuration defaults', function () {
  this.timeout(30000);

  it('come from the schemas', async () => {
    const { child, configuration } = await bootConfiguration({}, [AUTHZ_RBAC_CONFIGURATION_SCHEMA, AUTHZ_TOKEN_CONFIGURATION_SCHEMA]);
    try {
      const { stores, ...rbac } = configuration.get<Record<string, unknown>>(['authz', 'rbac']);
      expect(stores).to.not.equal(undefined);
      expect(rbac).to.deep.equal({
        roles: {},
        ladders: {},
        rules: [],
        groupPrincipal: { role: 'group.member', scopeType: 'group' },
        defaultRoles: [],
        anonymousRoles: [],
        serviceRoles: {},
        cache: { assignmentsTtlSeconds: 60, maxSubjects: 10_000, rolesCheckSeconds: 60 },
        maxSetDepth: 8,
        setsWithin: [],
      });
      expect(configuration.get(['authz', 'token'])).to.deep.equal({ excludedRoles: [], rolePolicy: { service: 'OwnRolesTokenRolePolicy' } });
    } finally {
      await child.dispose();
    }
  });

  it('the guard schema creates no authz.admin.guard, which the authz schema would refuse without privilegedPermission', async () => {
    expect(shippedAdmin.authz.admin.guard.keepHolders).to.deep.equal([]);
    const { child, configuration } = await bootConfiguration({}, [AUTHZ_CONFIGURATION_SCHEMA, AUTHZ_RBAC_GUARD_CONFIGURATION_SCHEMA]);
    try {
      expect(configuration.get(['authz', 'admin', 'guard'])).to.equal(undefined);
      configuration.set(['authz', 'admin', 'maxBatch'], 5);
      expect(configuration.get(['authz', 'admin', 'maxBatch'])).to.equal(5);
    } finally {
      await child.dispose();
    }
  });
});
