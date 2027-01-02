import assert from 'node:assert/strict';
import 'mocha';
import { ALICE, BOB, WRONG, pw } from '@spinajs/authn-testing';
import sinon from 'sinon';

import type { AuthnContext, AuthnFacts, Credentials, IdentityRef, SessionHandle, StrategyOutcome } from '../../src/index.js';
import { aliceSession, bearer, callKeys, ctx, identityKeys, listed, pendingAlice, reasonsOf, seed, strategy, useCoreApp, verifyCalls } from '../support/core-app.js';
import type { CoreApp } from '../support/core-app.js';

const NOW = new Date('2026-10-03T10:00:00Z');
const FACTS: AuthnFacts = { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: NOW };
const password = pw(ALICE.login, ALICE.password);

describe('DefaultAuthnService.reauthenticate', function () {
  this.timeout(30000);

  const boot = useCoreApp();

  const again = (p: CoreApp, session: SessionHandle, c: Credentials = password, over: Partial<AuthnContext> = {}) => p.service.reauthenticate(session, c, ctx({ purpose: 'reauth', session, ...over }));

  it('answers true for the session identity, counts the reauth flow and changes no session (D14)', async () => {
    const p = await boot();
    const { a, session } = await aliceSession(p);
    const before = await p.sessions.restore(session.id);
    p.events.clear();
    assert.strictEqual(await again(p, session), true);
    assert.deepStrictEqual(callKeys(p.attempts, 'reauth'), [identityKeys(a)]);
    assert.deepStrictEqual(callKeys(p.succeeds, 'reauth'), [identityKeys(a)]);
    assert.deepStrictEqual((await p.sessions.restore(session.id))?.facts, before!.facts);
    assert.deepStrictEqual(
      p.events.all().map((e) => `${e.type}:${e.outcome}:${e.identity?.id}`),
      [`reauth:success:${a.id}`],
    );
    assert.ok(!JSON.stringify(p.events.all()).includes(ALICE.password));
  });

  it("answers false for another identity's correct password", async () => {
    const p = await boot();
    const { session } = await aliceSession(p);
    await seed(p, BOB);
    assert.strictEqual(await again(p, session, pw(BOB.login, BOB.password)), false);
    assert.deepStrictEqual(reasonsOf(p, 'reauth'), ['other_identity']);
    assert.deepStrictEqual(callKeys(p.succeeds, 'reauth'), []);
  });

  it('answers false once the reauth account key is spent, verifying nothing, and audits throttle.block', async () => {
    const p = await boot();
    const { session } = await aliceSession(p);
    for (let i = 0; i < 3; i++) assert.strictEqual(await again(p, session, pw(ALICE.login, WRONG), { now: NOW }), false);
    const verified = verifyCalls(p);
    assert.strictEqual(await again(p, session, password, { now: NOW }), false);
    assert.strictEqual(verifyCalls(p), verified, 'nothing verified');
    assert.strictEqual(p.events.ofType('throttle.block').length, 1);
    assert.strictEqual(await again(p, session, password, { now: new Date(NOW.getTime() + 1000) }), true);
  });

  it('answers false for a pending, a revoked or an unknown session without counting', async () => {
    const p = await boot();
    const { a, pending } = await pendingAlice(p);
    const revoked = await p.sessions.issue(a, FACTS);
    await p.sessions.revoke(revoked);
    for (const session of [pending, revoked, { id: 'no-such-session', state: 'active' } as const]) assert.strictEqual(await again(p, session), false);
    assert.deepStrictEqual(callKeys(p.attempts, 'reauth'), []);
  });

  it("answers false on an impersonation session, even for the target's own password, without counting (M6)", async () => {
    const p = await boot();
    const a = await seed(p);
    const admin = p.identities.add({ login: 'admin@example.test' });
    const session = await p.sessions.issue(a, { ...FACTS, impersonator: admin });
    assert.strictEqual(await again(p, session), false);
    assert.deepStrictEqual(callKeys(p.attempts, 'reauth'), []);
    assert.strictEqual(verifyCalls(p), 0);
    assert.deepStrictEqual(
      p.events.ofType('reauth').map((e) => [e.outcome, e.reason, e.identity]),
      [['failure', 'impersonation', a]],
    );
  });

  it('answers false when the identity status now refuses', async () => {
    const p = await boot();
    const { a, session } = await aliceSession(p);
    p.identities.setStatus(a, { banned: true });
    assert.strictEqual(await again(p, session), false);
    assert.deepStrictEqual(reasonsOf(p, 'reauth'), ['banned']);
    assert.deepStrictEqual(callKeys(p.succeeds, 'reauth'), []);
  });

  it('takes no per-request credential as a re-authentication', async () => {
    const p = await boot();
    const { a, session } = await aliceSession(p);
    p.tokens.set('kit-token', a);
    const verified = verifyCalls(p);
    assert.strictEqual(await again(p, session, bearer('kit-token')), false);
    assert.strictEqual(verifyCalls(p), verified);
  });

  it('binds a delegation or an external outcome to the session identity only through its own link', async () => {
    const alice: IdentityRef = { type: 'user', id: 'alice' };
    const subject = (of: string): StrategyOutcome => ({ ok: true, external: { provider: 'kit-idp', subject: of }, method: 'oidc' });
    const outcomes: Record<string, StrategyOutcome> = {
      linked: subject('sub-alice'),
      unlinked: subject('sub-none'),
      other: subject('sub-bob'),
      delegation: { ok: true, identity: alice, method: 'password', delegation: { onBehalfOf: alice, mode: 'inherit' } },
    };
    const p = await boot({ strategies: listed(strategy('pwstub', { kinds: ['password'], interactive: true, verify: (c) => outcomes[(c as { password: string }).password] })) });
    p.identities.add({ ...alice, login: ALICE.login });
    await p.links.link(alice, { provider: 'kit-idp', subject: 'sub-alice' });
    await p.links.link(p.identities.add({ login: BOB.login }), { provider: 'kit-idp', subject: 'sub-bob' });
    const session = await p.sessions.issue(alice, FACTS);
    assert.strictEqual(await again(p, session, pw(ALICE.login, 'linked')), true);
    for (const which of ['delegation', 'unlinked', 'other']) assert.strictEqual(await again(p, session, pw(ALICE.login, which)), false, which);
    assert.deepStrictEqual(reasonsOf(p, 'reauth'), ['other_identity', 'other_identity', 'other_identity']);
  });

  it('answers false when the strategy throws, auditing the error class only', async () => {
    const boom = strategy('local', {
      kinds: ['password'],
      interactive: true,
      verify: () => {
        throw new TypeError(`bad ${ALICE.password}`);
      },
    });
    const p = await boot({ strategies: listed(boom) });
    const session = await p.sessions.issue(await seed(p), FACTS);
    assert.strictEqual(await again(p, session), false);
    const [e] = p.events.ofType('reauth');
    assert.deepStrictEqual([e.reason, e.data], ['strategy_error', { error: 'TypeError' }]);
  });

  it('answers false, not a rejection, when a store fails after the credentials verified (A02)', async () => {
    const p = await boot();
    const { session } = await aliceSession(p);
    sinon.stub(p.identities, 'status').rejects(new RangeError('users store down'));
    assert.strictEqual(await again(p, session), false);
    const [e] = p.events.ofType('reauth');
    assert.deepStrictEqual([e.outcome, e.reason, e.data], ['failure', 'store_error', { error: 'RangeError' }]);
  });
});
