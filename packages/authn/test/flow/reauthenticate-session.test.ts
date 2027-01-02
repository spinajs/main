import assert from 'node:assert/strict';
import 'mocha';
import { fakeHash } from '@spinajs/authn-testing';
import { InvalidOperation, errorClassOf } from '@spinajs/exceptions';

import type { AuthnContext, IdentityRef, SessionHandle } from '../../src/index.js';
import { buildCore, useHarnessLog } from '../behaviour/harness.js';
import type { CoreParts } from '../behaviour/harness.js';

const ALICE = { login: 'alice@example.test', password: 'Alice-Pass-1234' };
const STALE_MS = 3_600_000;

const ctx = (over: Partial<AuthnContext> = {}): AuthnContext => ({ now: new Date(), ip: '192.0.2.10', purpose: 'reauth', ...over });
const password = (value: string) => ({ kind: 'password', login: ALICE.login, password: value }) as const;

// By name: the kit's fakes throw the class of the compiled package, the service under test the one of src.
const sessionEnded = (err: unknown): boolean => errorClassOf(err) === 'SessionEnded';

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

  it('throws SessionEnded when the session ends before it is issued again, or right after', async () => {
    const { a, session } = await staleSession();
    const succeed = parts.throttle.succeed.bind(parts.throttle);
    parts.throttle.succeed = async (keys, flow) => {
      await succeed(keys, flow);
      await parts.sessions.revoke(session);
    };
    await assert.rejects(parts.service.reauthenticateSession(session, password(ALICE.password), ctx()), sessionEnded);
    parts.throttle.succeed = succeed;

    const other = await parts.sessions.issue(a, { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date() });
    const reissue = parts.sessions.reissue.bind(parts.sessions);
    parts.sessions.reissue = async (h, change) => {
      const next = await reissue(h, change);
      await parts.sessions.revoke(next);
      return next;
    };
    await assert.rejects(parts.service.reauthenticateSession(other, password(ALICE.password), ctx()), sessionEnded);
  });

  it('rejects with the InvalidOperation of the session store or the throttle, which says nothing about the session', async () => {
    const fault = new InvalidOperation('not configured');
    const { session } = await staleSession();
    const attempt = parts.throttle.attempt.bind(parts.throttle);
    parts.throttle.attempt = async () => {
      throw fault;
    };
    await assert.rejects(parts.service.reauthenticateSession(session, password(ALICE.password), ctx()), (e) => e === fault);
    parts.throttle.attempt = attempt;

    const restore = parts.sessions.restore.bind(parts.sessions);
    parts.sessions.restore = async () => {
      throw fault;
    };
    await assert.rejects(parts.service.reauthenticateSession(session, password(ALICE.password), ctx()), (e) => e === fault);
    parts.sessions.restore = restore;
    assert.ok(await parts.sessions.restore(session.id));
  });
});
