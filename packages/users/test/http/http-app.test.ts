import assert from 'node:assert/strict';
import 'mocha';
import type { ProbeBody } from '@spinajs/authn-testing';

import { PROBE_PATH } from '../support/AuthnProbeController.js';
import { startUsersHttpApp, stopUsersHttpApp, usersHttpApp } from '../support/http-app.js';

describe('users http app (C3b test support)', function () {
  this.timeout(120000);

  describe('started without root RBAC', function () {
    before(async function () {
      await startUsersHttpApp();
    });

    after(async function () {
      await stopUsersHttpApp();
    });

    it('boots the root domain and serves requests', async function () {
      const app = usersHttpApp();
      assert.equal((await app.send({ method: 'GET', path: '/auth' })).status, 401);
      const probe = await app.send({ method: 'GET', path: `/${PROBE_PATH}` });
      assert.equal(probe.status, 200);
      assert.equal((probe.body as ProbeBody).principal, null);
    });
  });
});
