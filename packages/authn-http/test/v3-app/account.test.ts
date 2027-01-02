import 'mocha';

import { startApp, stopApp } from './app.js';
import { groupsOffSuite, groupsOnSuite, registrationOffSuite } from './suites/groups-off.js';
import { loginSuite } from './suites/login.js';
import { mfaSuite } from './suites/mfa.js';
import { sessionsSuite } from './suites/sessions.js';
import { activeRoleSuite } from './suites/active-role.js';
import { impersonationSuite, impersonationWithoutPasswordSuite } from './suites/impersonation.js';
import { routeTableSuite } from './suites/route-table.js';
import { accountInputSuite } from './suites/input.js';

describe('3.0 account routes (N8a task 6, test wiring of the N8c cutover)', function () {
  this.timeout(60000);

  describe('route groups without their service', groupsOffSuite);

  describe('with RoleSource and ImpersonationGuard registered', () => {
    before(() => startApp());
    after(stopApp);

    describe('route groups with their service', groupsOnSuite);
    describe('login, logout, whoami', loginSuite);
    describe('MFA completion of a pending session', mfaSuite);
    describe('sessions', sessionsSuite);
    describe('active role', activeRoleSuite);
    describe('impersonation', impersonationSuite);
    describe('route table', routeTableSuite);
    describe('input the DTOs refuse (V2)', accountInputSuite);
  });

  describe('impersonation with authn.impersonation.requirePassword false', impersonationWithoutPasswordSuite);
  describe('registration switched off', registrationOffSuite);
});
