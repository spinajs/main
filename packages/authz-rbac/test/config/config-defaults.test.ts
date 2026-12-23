import * as chai from 'chai';
import 'mocha';
import { AUTHZ_CONFIGURATION_SCHEMA } from '@spinajs/authz';
import { bootConfiguration } from '@spinajs/authz-testing';

import shippedAdmin from '../../src/config/admin.js';
import shipped from '../../src/config/authz-rbac.js';
import { AUTHZ_RBAC_CONFIGURATION_SCHEMA, AUTHZ_RBAC_GUARD_CONFIGURATION_SCHEMA, AUTHZ_TOKEN_CONFIGURATION_SCHEMA } from '../../src/index.js';

const expect = chai.expect;

describe('authz-rbac shipped config', function () {
  this.timeout(30000);

  it('holds the authz.rbac and authz.token schema defaults, store names aside', async () => {
    const { child, configuration } = await bootConfiguration({}, [AUTHZ_RBAC_CONFIGURATION_SCHEMA, AUTHZ_TOKEN_CONFIGURATION_SCHEMA]);
    try {
      const { stores, ...rbac } = configuration.get<Record<string, unknown>>(['authz', 'rbac']);
      expect(stores).to.not.equal(undefined);
      expect(shipped.authz.rbac).to.deep.equal(rbac);
      expect(shipped.authz.token).to.deep.equal(configuration.get(['authz', 'token']));
    } finally {
      await child.dispose();
    }
  });

  it('lists no store name: config arrays concatenate, so a shipped list would add to the app one', () => {
    expect(shipped.authz.rbac).to.not.have.property('stores');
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
