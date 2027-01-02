import assert from 'node:assert/strict';
import 'mocha';
import sinon from 'sinon';
import { fakeHash } from '@spinajs/authn-testing';

import { AuthnService, FreshAuthCheck, isFresh, isMfaFresh } from '../../src/index.js';
import type { AuthnContext, AuthnFacts, Credentials, IdentityRef, SessionHandle } from '../../src/index.js';
import { buildCore, useHarnessLog, violationPaths } from '../behaviour/harness.js';
import type { CoreParts } from '../behaviour/harness.js';

const SECOND = 1000;
const T0 = new Date('2026-10-03T10:00:00Z');
const at = (ms: number) => new Date(T0.getTime() + ms);
const ALICE = { login: 'alice@example.test', password: 'Alice-Pass-1234' };
const pw = (password: string): Credentials => ({ kind: 'password', login: ALICE.login, password });

describe('fresh auth', function () {
  this.timeout(30000);

  useHarnessLog();

  describe('isFresh', () => {
    const facts = { authenticatedAt: T0 };

    it('is fresh up to and including maxAgeSeconds', () => {
      assert.strictEqual(isFresh(facts, T0, 300), true);
      assert.strictEqual(isFresh(facts, at(300 * SECOND), 300), true);
      assert.strictEqual(isFresh(facts, at(300 * SECOND + 1), 300), false);
    });

    it('is not fresh for an authentication time in the future or not a valid date', () => {
      assert.strictEqual(isFresh(facts, at(-1), 300), false);
      assert.strictEqual(isFresh({ authenticatedAt: new Date(NaN) }, T0, 300), false);
      assert.strictEqual(isFresh({ authenticatedAt: '2026-10-03T10:00:00Z' as unknown as Date }, T0, 300), false);
      assert.strictEqual(isFresh(facts, new Date(NaN), 300), false);
    });

    it('rejects a maxAgeSeconds that is not a positive number', () => {
      for (const bad of [0, -1, Number.NaN, Infinity, '300' as unknown as number]) assert.throws(() => isFresh(facts, T0, bad), String(bad));
    });
  });

  describe('isMfaFresh', () => {
    it('is fresh up to and including maxAgeSeconds', () => {
      assert.strictEqual(isMfaFresh({ mfaAt: T0 }, at(300 * SECOND), 300), true);
      assert.strictEqual(isMfaFresh({ mfaAt: T0 }, at(300 * SECOND + 1), 300), false);
      assert.strictEqual(isMfaFresh({ mfaAt: T0 }, at(-1), 300), false);
    });

    it('is not fresh without mfaAt, however recent the login is, nor while impersonating', () => {
      const facts: Pick<AuthnFacts, 'authenticatedAt' | 'mfaAt'> = { authenticatedAt: T0 };
      assert.strictEqual(isMfaFresh(facts, T0, 300), false);
      assert.strictEqual(isMfaFresh({ mfaAt: T0, impersonator: { type: 'user', id: 'admin' } }, T0, 300), false);
    });
  });

  describe('FreshAuthCheck', () => {
    let parts: CoreParts | undefined;

    afterEach(async () => {
      await parts?.dispose();
      parts = undefined;
    });

    async function boot(freshAuth?: unknown): Promise<{ p: CoreParts; fresh: FreshAuthCheck; a: IdentityRef }> {
      parts = await buildCore({}, freshAuth === undefined ? {} : { raw: { authn: { freshAuth } } });
      const a = parts.identities.add({ login: ALICE.login, email: ALICE.login });
      await parts.passwords.set(a, fakeHash(ALICE.password));
      return { p: parts, fresh: await parts.child.resolve(FreshAuthCheck), a };
    }

    const issue = (p: CoreParts, a: IdentityRef, opts?: { pending?: { steps: readonly string[] } }): Promise<SessionHandle> => p.sessions.issue(a, { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: T0 }, opts);
    const ctx = (now: Date, session: SessionHandle): AuthnContext => ({ now, session, ip: '192.0.2.10', purpose: 'reauth' });

    it("does not collide in DI with authn-http's FreshAuth policy (I3)", async () => {
      // DI keys registrations and instances by class name; authn-http's route policy is a class named FreshAuth.
      const Policy = { FreshAuth: class {} }.FreshAuth;
      parts = await buildCore({}, { register: (c) => c.register(Policy).asSelf() });
      const policy = await parts.child.resolve(Policy);
      const fresh = await parts.child.resolve(FreshAuthCheck);
      assert.ok(fresh instanceof FreshAuthCheck);
      assert.ok(policy instanceof Policy);
    });

    it('gets 300 from the schema default when authn.freshAuth is unset', async () => {
      const { p, fresh } = await boot();
      assert.strictEqual(p.configuration.get('authn.freshAuth.maxAgeSeconds'), 300);
      assert.strictEqual(fresh.maxAgeSeconds, 300);
    });

    it('reads the configured authn.freshAuth.maxAgeSeconds', async () => {
      assert.strictEqual((await boot({ maxAgeSeconds: 60 })).fresh.maxAgeSeconds, 60);
    });

    it('follows the Configuration after boot rather than a snapshot', async () => {
      const { p, fresh, a } = await boot({ maxAgeSeconds: 60 });
      p.configuration.set('authn.freshAuth.maxAgeSeconds', 90);
      assert.strictEqual(fresh.maxAgeSeconds, 90);
      const s = await issue(p, a);
      assert.strictEqual(await fresh.check(s, ctx(at(90 * SECOND), s)), true);
      assert.strictEqual(await fresh.check(s, ctx(at(90 * SECOND + 1), s)), false);
    });

    it('refuses a maxAgeSeconds that is not a positive integer, naming its path', async () => {
      for (const bad of [0, -5, 1.5, 'abc']) {
        const paths = await violationPaths(boot({ maxAgeSeconds: bad }));
        assert.ok(paths.includes('authn.freshAuth.maxAgeSeconds'), `${String(bad)}: ${paths.join(', ')}`);
      }
    });

    it('passes a session authenticated within maxAgeSeconds, up to the boundary, without verifying', async () => {
      const { p, fresh, a } = await boot();
      const s = await issue(p, a);
      const local = p.strategies[0].instance as unknown as { verifyCalls: unknown[] };
      assert.strictEqual(await fresh.check(s, ctx(at(300 * SECOND), s)), true);
      assert.strictEqual(await fresh.check(s, ctx(at(300 * SECOND), s), pw('wrong')), true, 'a fresh session needs no re-authentication');
      assert.strictEqual(local.verifyCalls.length, 0);
      assert.strictEqual(await fresh.check(s, ctx(at(300 * SECOND + 1), s)), false);
    });

    it('passes a stale session only with an inline re-authentication of its identity', async () => {
      const { p, fresh, a } = await boot();
      const s = await issue(p, a);
      const late = ctx(at(301 * SECOND), s);
      assert.strictEqual(await fresh.check(s, late), false);
      assert.strictEqual(await fresh.check(s, late, pw('Wrong-Pass-9876')), false);
      assert.strictEqual(await fresh.check(s, late, pw(ALICE.password)), true);
      assert.strictEqual((await p.sessions.restore(s.id))?.facts.authenticatedAt.getTime(), T0.getTime(), 're-authentication changes no session');
      assert.strictEqual(await fresh.check(s, late), false, 'and counts for that request only');
    });

    describe('confirm', () => {
      const at301 = at(301 * SECOND);
      const reauths = (p: CoreParts) => p.events.ofType('reauth').map((e) => [e.outcome, e.reason]);

      async function stale(freshAuth?: unknown) {
        const booted = await boot(freshAuth);
        const s = await issue(booted.p, booted.a);
        return { ...booted, s, stored: (await booted.p.sessions.restore(s.id))! };
      }

      it('a recent login passes, and the password is not looked at', async () => {
        const { p, fresh, s, stored } = await stale();
        assert.deepStrictEqual(await fresh.confirm(stored, 'Wrong-Pass-9876', ctx(at(300 * SECOND), s)), { ok: true });
        assert.deepStrictEqual(await fresh.confirm(stored, undefined, ctx(at(60 * SECOND), s), 30), { ok: false, code: 'fresh_auth_required' }, 'the age of the caller');
        assert.deepStrictEqual(reauths(p), []);
      });

      it('a stale login needs the right password', async () => {
        const { p, fresh, s, stored } = await stale();
        for (const none of [undefined, '', 42]) assert.deepStrictEqual(await fresh.confirm(stored, none, ctx(at301, s)), { ok: false, code: 'fresh_auth_required' });
        assert.deepStrictEqual(reauths(p), []);
        assert.deepStrictEqual(await fresh.confirm(stored, ALICE.password, ctx(at301, s)), { ok: true, credentials: pw(ALICE.password) });
        assert.deepStrictEqual(await fresh.confirm(stored, 'Wrong-Pass-9876', ctx(at301, s)), { ok: false, code: 'reauth_failed' });
      });

      it('hands the request on to the re-authentication, only with the purpose reauth', async () => {
        const { p, fresh, s, stored } = await stale();
        const reauthenticate = sinon.spy(await p.child.resolve(AuthnService), 'reauthenticate');
        const request: AuthnContext = { ...ctx(at301, s), purpose: 'request', userAgent: 'curl/8' };

        assert.deepStrictEqual(await fresh.confirm(stored, ALICE.password, request), { ok: true, credentials: pw(ALICE.password) });

        assert.deepStrictEqual(reauthenticate.args, [[stored.handle, pw(ALICE.password), { ...request, session: stored.handle, purpose: 'reauth' }]]);
      });

      it('answers a throttled password as a refused one, and rejects for neither', async () => {
        const { fresh, s, stored } = await stale();
        for (let i = 0; i < 20; i++) assert.deepStrictEqual(await fresh.confirm(stored, 'Wrong-Pass-9876', ctx(at301, s)), { ok: false, code: 'reauth_failed' });
        assert.deepStrictEqual(await fresh.confirm(stored, ALICE.password, ctx(at301, s)), { ok: false, code: 'reauth_failed' }, 'the right password, throttled');
      });

      it('audits a password that no strategy sees: too long, or an identity without a login', async () => {
        const { p, fresh, s, stored } = await stale();
        assert.deepStrictEqual(await fresh.confirm(stored, 'x'.repeat(1025), ctx(at301, s)), { ok: false, code: 'reauth_failed' });
        p.identities.display = async () => ({});
        assert.deepStrictEqual(await fresh.confirm(stored, ALICE.password, ctx(at301, s)), { ok: false, code: 'reauth_failed' });
        assert.deepStrictEqual(reauths(p), [
          ['failure', 'password_too_long'],
          ['failure', 'no_login'],
        ]);
      });

      it('asks for the second factor before the password under requireMfa', async () => {
        const { p, fresh, a, s, stored } = await stale({ requireMfa: true });
        p.step.enrol(a);
        assert.deepStrictEqual(await fresh.confirm(stored, ALICE.password, ctx(at301, s)), { ok: false, code: 'fresh_mfa_required' });
        assert.deepStrictEqual(reauths(p), []);
      });

      it('takes the age of the caller for the second factor too', async () => {
        const { p, fresh, a } = await boot({ requireMfa: true });
        p.step.enrol(a);
        const h = await p.sessions.issue(a, { method: 'password', strategy: 'local', assurance: 'aal2', mfa: ['fake'], authenticatedAt: at(60 * SECOND), mfaAt: T0 });
        const stored = (await p.sessions.restore(h.id))!;
        const later = ctx(at(61 * SECOND), h);
        assert.deepStrictEqual(await fresh.confirm(stored, undefined, later, 60), { ok: false, code: 'fresh_mfa_required' });
        assert.deepStrictEqual(await fresh.confirm(stored, undefined, later, 61), { ok: true });
      });

      it('refuses a pending session and an impersonation, even with a recent login', async () => {
        const { p, fresh, a } = await boot();
        const pending = await issue(p, a, { pending: { steps: ['fake'] } });
        const imp = await p.sessions.issue(a, { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: T0, impersonator: { type: 'user', id: 'admin' } });
        for (const h of [pending, imp]) {
          assert.deepStrictEqual(await fresh.confirm((await p.sessions.restore(h.id))!, ALICE.password, ctx(T0, h)), { ok: false, code: 'session_required' });
        }
      });
    });

    describe('authn.freshAuth.requireMfa', () => {
      const issueWith = (p: CoreParts, a: IdentityRef, mfaAt?: Date) => p.sessions.issue(a, { method: 'password', strategy: 'local', assurance: 'aal2', mfa: ['fake'], authenticatedAt: T0, ...(mfaAt ? { mfaAt } : {}) });

      it('off by default: an enrolled identity needs no recent second factor', async () => {
        const { p, fresh, a } = await boot();
        assert.strictEqual(p.configuration.get('authn.freshAuth.requireMfa'), false);
        p.step.enrol(a);
        const s = await issueWith(p, a);
        assert.strictEqual(await fresh.check(s, ctx(T0, s)), true);
      });

      it('on: an identity enrolled in no step keeps the login-age rule', async () => {
        const { p, fresh, a } = await boot({ requireMfa: true });
        const s = await issueWith(p, a);
        assert.strictEqual(await fresh.check(s, ctx(at(300 * SECOND), s)), true);
        const late = ctx(at(301 * SECOND), s);
        assert.strictEqual(await fresh.check(s, late), false);
        assert.strictEqual(await fresh.check(s, late, pw(ALICE.password)), true);
      });

      it('on: an enrolled identity needs a step verified within maxAgeSeconds, which no password replaces', async () => {
        const { p, fresh, a } = await boot({ requireMfa: true });
        p.step.enrol(a);
        const without = await issueWith(p, a);
        assert.strictEqual(await fresh.check(without, ctx(T0, without)), false);
        assert.strictEqual(await fresh.check(without, ctx(T0, without), pw(ALICE.password)), false);

        const s = await issueWith(p, a, at(100 * SECOND));
        assert.strictEqual(await fresh.check(s, ctx(at(400 * SECOND), s), pw(ALICE.password)), true);
        assert.strictEqual(await fresh.check(s, ctx(at(400 * SECOND + 1), s), pw(ALICE.password)), false);
      });
    });

    it('lacksRecentMfa: an enrolled identity without a second factor within the age, whatever requireMfa says', async () => {
      const { p, fresh, a } = await boot();
      const facts: AuthnFacts = { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: T0 };
      assert.strictEqual(await fresh.lacksRecentMfa(a, facts, T0), false, 'enrolled in no step');
      p.step.enrol(a);
      assert.strictEqual(await fresh.lacksRecentMfa(a, facts, T0), true);
      assert.strictEqual(await fresh.needsMfa(a, facts, T0), false, 'requireMfa is off');
      const verified = { ...facts, mfaAt: T0 };
      assert.strictEqual(await fresh.lacksRecentMfa(a, verified, at(300 * SECOND)), false);
      assert.strictEqual(await fresh.lacksRecentMfa(a, verified, at(300 * SECOND + 1)), true);
      assert.strictEqual(await fresh.lacksRecentMfa(a, verified, at(61 * SECOND), 60), true);
    });

    it('refuses a pending or unknown session', async () => {
      const { p, fresh, a } = await boot();
      const pending = await issue(p, a, { pending: { steps: ['fake'] } });
      assert.strictEqual(await fresh.check(pending, ctx(T0, pending)), false);
      assert.strictEqual(await fresh.check(pending, ctx(T0, pending), pw(ALICE.password)), false);
      const gone: SessionHandle = { id: 'no-such-session', state: 'active' };
      assert.strictEqual(await fresh.check(gone, ctx(T0, gone)), false);
    });

    it('answers false, not a rejection, for a handle without an id', async () => {
      const { fresh } = await boot();
      for (const missing of [{}, { id: 42 }, { id: '' }]) {
        const h = missing as unknown as SessionHandle;
        assert.strictEqual(await fresh.check(h, { now: T0, purpose: 'reauth' }, pw(ALICE.password)), false, JSON.stringify(missing));
      }
    });
  });
});
