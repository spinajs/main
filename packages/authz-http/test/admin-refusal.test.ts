import 'mocha';
import { expect } from 'chai';
import { AuthzAdminFailure } from '@spinajs/authz';

import { adminErrorStatus, refused } from '../src/index.js';

const STATUS: Readonly<Record<string, number>> = {
  forbidden: 403,
  escalation: 403,
  last_holder: 403,
  self_lockout: 403,
  protected_role: 403,
  'hook:frozen': 403,
  hook_error: 500,
  not_found: 404,
  conflict: 409,
  unknown_role: 400,
  invalid_batch: 400,
};

describe('the answer to a refused AuthzAdmin command', () => {
  it('has a status per code', () => {
    for (const [code, status] of Object.entries(STATUS)) expect(adminErrorStatus(code), code).to.eq(status);
  });

  it('is a response of that status with the code, the message and the field when there is one', () => {
    for (const [code, status] of Object.entries(STATUS)) expect(refused(new AuthzAdminFailure(code, 'no')).statusCode, code).to.eq(status);
    expect(refused(new AuthzAdminFailure('hook:frozen', 'no changes today')).data).to.deep.eq({ error: { code: 'hook:frozen', message: 'no changes today' } });
    expect(refused(new AuthzAdminFailure('last_holder', 'keep one', 'subject')).data).to.deep.eq({ error: { code: 'last_holder', message: 'keep one', field: 'subject' } });
  });
});
