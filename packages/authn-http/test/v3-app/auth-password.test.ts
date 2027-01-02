import 'mocha';

import { passwordRoutesSuite } from './suites/password.js';

// With and without authn-local: test/v3/route-groups-boot.test.ts.
describe('3.0 password routes (N8b task 1)', function () {
  this.timeout(60000);

  describe('over a recording PasswordService', passwordRoutesSuite);
});
