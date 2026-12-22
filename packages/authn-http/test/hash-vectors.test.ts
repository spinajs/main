import 'mocha';
import { expect } from 'chai';

import '../src/api.js';
import { pendingSessionKeyOf } from '../src/rate-limits.js';
import { logHash } from '../src/session-cookie.js';

describe('authn-http hash vectors', () => {
  it('logHash keeps its fixed outputs', () => {
    expect(logHash('sess-1')).to.eq('99c6c09203f3e8a4');
    expect(logHash('')).to.eq('0944e60a46803c91');
    expect(logHash('ünï©ode-✓')).to.eq('e58c33c7a50179e4');
  });

  it('pendingSessionKeyOf keeps its fixed outputs', () => {
    const ctx = (id: string) => ({ storage: { AuthnSession: { handle: { state: 'pending', id } } } }) as never;
    expect(pendingSessionKeyOf(ctx('abc'), 'secret')).to.eq('pending:e695a37355158c603c98d7f72160feb344c3bf5f1fd4a23970f5c14ada5b4b38');
    expect(pendingSessionKeyOf(ctx('ünï-1'), 'sécret-✓')).to.eq('pending:5252064986210724db0dba6cb0fdba31fb92d537f46ec8febfebf9dd1f4ab7ea');
  });
});
