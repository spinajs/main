import assert from 'node:assert/strict';
import 'mocha';
import { fakeHash } from '@spinajs/authn-testing';
import { InvalidOperation } from '@spinajs/exceptions';

import type { AuthnContext, IdentityRef, SessionHandle } from '../../src/index.js';
import { buildCore, useHarnessLog } from '../behaviour/harness.js';
import type { CoreParts } from '../behaviour/harness.js';

const ALICE = { login: 'alice@example.test', password: 'Alice-Pass-1234' };
const STALE_MS = 3_600_000;

const ctx = (over: Partial<AuthnContext> = {}): AuthnContext => ({ now: new Date(), ip: '192.0.2.10', purpose: 'reauth', ...over });
const password = (value: string) => ({ kind: 'password', login: ALICE.login, password: value }) as const;

describe('AuthnService.reauthenticateSession', function () {
  this.timeout(30000);

  useHarnessLog();

  let parts: CoreParts;

  beforeEach(async () => {
    parts = await buildCore();
  });

  afterEach(() => parts.dispose());

  async function staleSession(): Promise<{ a: IdentityRef; session: SessionHandle }> {
    const a = parts.identities.add({ login: ALICE.login, email: ALICE.login });
    await parts.passwords.set(a, fakeHash(ALICE.password));
    const session = await parts.sessions.issue(a, { method: 'password', strategy: 'local', assurance: 'aal2', mfa: ['totp'], authenticatedAt: new Date(Date.now() - STALE_MS) });
    await parts.sessions.set(session, 'ActiveRole', 'editor');
    return { a, session };
  }

  it('moves the session to a new id, fresh as of ctx.now, with its identity, factors and data', async () => {
    const { a, session } = await staleSession();
    const c = ctx();
    const r = await parts.service.reauthenticateSession(session, password(ALICE.password), c);

    assert.ok(r.status === 'success' && r.session && r.session.id !== session.id);
    assert.deepStrictEqual(r.identity, a);
    assert.ok(!('authenticatedAt' in r.facts));
    assert.strictEqual(await parts.sessions.restore(session.id), null, 'the old id is dead');
    const stored = await parts.sessions.restore(r.session.id);
    assert.strictEqual(stored?.facts.authenticatedAt.getTime(), c.now.getTime());
    assert.strictEqual(stored.facts.assurance, 'aal2');
    assert.deepStrictEqual([...stored.facts.mfa], ['totp']);
    assert.strictEqual(stored.data.get('ActiveRole'), 'editor');
    assert.deepStrictEqual(
      parts.events.all().map((e) => `${e.type}:${e.outcome}`),
      ['reauth:success'],
    );
  });

  it('answers a wrong and a throttled password alike, without a wait, and leaves the session as it was', async () => {
    const { session } = await staleSession();
    const before = await parts.sessions.restore(session.id);
    const c = ctx();
    for (let i = 0; i < 10; i++) {
      assert.deepStrictEqual(await parts.service.reauthenticateSession(session, password('Wrong-Pass-9876'), c), { status: 'failure', reason: 'invalid_credentials' });
    }
    assert.ok(parts.events.ofType('throttle.block').length > 0, 'the last ones were throttled');
    assert.deepStrictEqual((await parts.sessions.restore(session.id))?.facts, before?.facts);
  });

  it('throws InvalidOperation when the session ends before it is issued again', async () => {
    const { session } = await staleSession();
    parts.sessions.reissue = async () => {
      throw new InvalidOperation('Unknown or expired session');
    };
    await assert.rejects(parts.service.reauthenticateSession(session, password(ALICE.password), ctx()), InvalidOperation);
  });
});
