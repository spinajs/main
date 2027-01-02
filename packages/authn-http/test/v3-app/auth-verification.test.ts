import 'mocha';

import { verificationRoutesSuite } from './suites/verification.js';

describe('3.0 address verification routes (FEAT-2)', function () {
  this.timeout(60000);

  describe('over a recording PasswordService', verificationRoutesSuite);
});
