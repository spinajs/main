import 'mocha';

import { startApp, stopApp } from './app.js';
import { passwordRoutesSuite } from './suites/password.js';

// Sorts before behaviour/: the recording services registered here must not shadow authn-local's there
// (n8b-harness checks it). With and without authn-local: test/v3/route-groups-boot.test.ts.
describe('3.0 password routes (N8b task 1)', function () {
  this.timeout(60000);

  before(startApp);
  after(stopApp);

  describe('over a recording PasswordService and PasswordResetService', passwordRoutesSuite);
});
