import 'mocha';

import { codeRoutesSuite } from './suites/code.js';

describe('3.0 email code routes (FEAT-3)', function () {
  this.timeout(60000);

  describe('over a recording PasswordService', codeRoutesSuite);
});
