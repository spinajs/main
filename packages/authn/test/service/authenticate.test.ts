import assert from 'node:assert/strict';
import 'mocha';
import { ALICE, IP_A, NOBODY, WRONG, pw } from '@spinajs/authn-testing';
import type { FakeStrategy } from '@spinajs/authn-testing';
import sinon from 'sinon';

import type { MemoryAuthnThrottle } from '../../src/index.js';
import type { Credentials, IdentityRef, StrategyOutcome, ThrottleKey } from '../../src/index.js';
import { bearer, callKeys, ctx, failure, failuresOf, listed, login, seed, strategy, success, tokenOf, useCoreApp, verifyCalls } from '../support/core-app.js';
import type { CoreApp } from '../support/core-app.js';

const OWNER: IdentityRef = { type: 'user', id: 'owner-1' };
const AGENT: IdentityRef = { type: 'agent', id: 'agent-1' };
const SERVICE: IdentityRef = { type: 'service', id: 'svc-1' };

type Ok = Extract<StrategyOutcome, { ok: true }>;
/** A per-request strategy that answers `outcome` for the owner. */
const answering = (name: string, outcome: Partial<Ok> = {}): FakeStrategy => strategy(name, { verify: () => ({ ok: true, identity: OWNER, method: 'token', ...outcome }) });
const refuse = (): StrategyOutcome => ({ ok: false, reason: 'invalid_credentials' });

const request = (p: CoreApp, c: Credentials = bearer('x')) => p.service.authenticate(c, ctx({ purpose: 'request' }));
/** The failures of every event type: a refused per-request credential is no login. */
const refusals = (p: CoreApp): (string | undefined)[] =>
  p.events
    .all()
    .filter((e) => e.outcome === 'failure')
    .map((e) => e.reason);

describe('DefaultAuthnService.authenticate', function () {
  this.timeout(30000);

  const start = useCoreApp();

  /** The listed strategies alone, and the owner they name. */
  async function boot(...strategies: FakeStrategy[]): Promise<CoreApp> {
    const p = await start({ strategies: listed(...strategies) });
    p.identities.add({ id: OWNER.id, login: 'owner@example.test' });
    return p;
  }

  describe('which strategy answers', () => {
    /** Takes the tokens `takes` accepts; the token `good` verifies. */
    const formatted = (name: string, takes: (token: string) => boolean, good: string): FakeStrategy =>
      strategy(name, {
        keys: (c) => (takes(tokenOf(c)) ? [{ kind: 'account', value: `${name}:1` }] : []),
        verify: (c) => {
          if (!takes(tokenOf(c))) return { ok: false, reason: 'unsupported_credentials' };
          return tokenOf(c) === good ? { ok: true, identity: OWNER, method: name } : refuse();
        },
      });

    async function bootBearers(): Promise<{ p: CoreApp; token: FakeStrategy; jwt: FakeStrategy }> {
      const token = formatted('token', (t) => t.startsWith('spt_'), 'spt_good');
      const jwt = formatted('jwt', (t) => t.split('.').length === 3, 'h.good.s');
      return { p: await boot(token, jwt), token, jwt };
    }

    it('sends each bearer value to the strategy whose format it has', async () => {
      const { p, token, jwt } = await bootBearers();
      assert.strictEqual(success(await request(p, bearer('spt_good'))).facts.strategy, 'token');
      assert.strictEqual(jwt.verifyCalls.length, 0, 'the jwt strategy never sees an spt_ value');
      assert.strictEqual(success(await request(p, bearer('h.good.s'))).facts.strategy, 'jwt');
      assert.strictEqual(token.verifyCalls.length, 2, 'the token strategy answered unsupported_credentials for the jwt');
      assert.strictEqual(jwt.verifyCalls.length, 1);
    });

    it('counts a failure once, with the keys it asked the throttle about: the candidates and the ip', async () => {
      const { p } = await bootBearers();
      const peek = sinon.spy(p.throttle as MemoryAuthnThrottle, 'peek');
      failure(await request(p, bearer('h.bad.s')), 'invalid_credentials');
      assert.deepStrictEqual(callKeys(p.attempts, 'login'), [[`account=request:jwt:1|${IP_A}`, `account-ip=request:jwt:1|${IP_A}`, `ip=${IP_A}`]]);
      assert.strictEqual(peek.callCount, 1);
      assert.deepStrictEqual(peek.firstCall.args[0], p.attempts.firstCall.args[0]);
    });

    it('deduplicates keys that several candidates give', async () => {
      const shared: ThrottleKey = { kind: 'account', value: 'same' };
      const p = await boot(strategy('a', { keys: () => [shared], verify: () => ({ ok: false, reason: 'unsupported_credentials' }) }), strategy('b', { keys: () => [shared, { kind: 'account', value: 'other' }], verify: refuse }));
      await p.service.authenticate(bearer('x'), ctx({ ip: undefined }));
      assert.deepStrictEqual(callKeys(p.attempts), [['account=request:same|', 'account=request:other|']]);
    });

    it('does not pass an invalid_credentials answer on to the next candidate', async () => {
      const { p, jwt } = await bootBearers();
      failure(await request(p, bearer('spt_bad')), 'invalid_credentials');
      assert.strictEqual(jwt.verifyCalls.length, 0);
    });

    it('answers unsupported_credentials when every candidate does, after counting once', async () => {
      const { p } = await bootBearers();
      failure(await request(p, bearer('opaque')), 'unsupported_credentials');
      assert.strictEqual(verifyCalls(p), 2);
      assert.deepStrictEqual(callKeys(p.attempts), [[`ip=${IP_A}`]]);
      assert.strictEqual(p.succeeds.callCount, 0);
      assert.deepStrictEqual(refusals(p), ['unsupported_credentials']);
    });

    it('answers unsupported_credentials without counting or asking for keys when no listed strategy takes the kind', async () => {
      const { p, token } = await bootBearers();
      failure(await request(p, { kind: 'kit-unknown' }), 'unsupported_credentials');
      assert.strictEqual(p.attempts.callCount, 0);
      assert.strictEqual(token.keyCalls.length, 0);
    });

    it('lists the registry strategies', async () => {
      const { p } = await bootBearers();
      assert.deepStrictEqual(
        p.service.strategies().map((s) => s.name),
        ['token', 'jwt'],
      );
    });
  });

  describe('a strategy that fails', () => {
    it('answers invalid_credentials when it throws, asks no other and audits the error class only', async () => {
      const thrower = strategy('thrower', {
        verify: () => {
          throw new RangeError('bad token spt_secret_value');
        },
      });
      const next = answering('next');
      const p = await boot(thrower, next);
      failure(await request(p, bearer('spt_secret_value')), 'invalid_credentials');
      assert.strictEqual(next.verifyCalls.length, 0, 'a throw is final');
      assert.strictEqual(p.succeeds.callCount, 0);
      const [e] = p.events.all();
      assert.deepStrictEqual([e.outcome, e.reason, e.data], ['failure', 'strategy_error', { error: 'RangeError' }]);
      assert.ok(!JSON.stringify(p.events.all()).includes('spt_secret_value'));
    });

    for (const [label, keys] of [
      [
        'throws',
        () => {
          throw new Error('boom');
        },
      ],
      ['answers a malformed key', () => [{ kind: 'account', value: 7 as unknown as string }]],
    ] as const) {
      it(`answers invalid_credentials without verifying when its throttleKeys ${label}`, async () => {
        const s = strategy('keys', { keys, verify: () => ({ ok: true, identity: OWNER, method: 'token' }) });
        const p = await boot(s);
        failure(await request(p), 'invalid_credentials');
        assert.strictEqual(s.verifyCalls.length, 0);
        assert.deepStrictEqual(refusals(p), ['strategy_error']);
      });
    }

    for (const [label, outcome] of [
      ['a success with neither an identity nor an external subject', { ok: true, method: 'token' }],
      ['a success with both', { ok: true, method: 'token', identity: OWNER, external: { provider: 'p', subject: 's' } }],
      ['no method', { ok: true, method: '', identity: OWNER }],
      ['an empty tenant', { ok: true, method: 'token', identity: OWNER, tenant: '' }],
      ['an mfaAt that is no valid date', { ok: true, method: 'token', identity: OWNER, mfaAt: new Date(NaN) }],
      ['an assurance outside aal1 and aal2', { ok: true, method: 'token', identity: OWNER, assurance: 'aal3' as never }],
      ['a failure with an unknown reason', { ok: false, reason: 'made_up' as never }],
    ] as [string, StrategyOutcome][]) {
      it(`answers invalid_credentials and audits strategy_contract for ${label} (D5)`, async () => {
        const p = await boot(strategy('odd', { verify: () => outcome }));
        failure(await request(p), 'invalid_credentials');
        assert.deepStrictEqual(refusals(p), ['strategy_contract']);
        assert.strictEqual(p.succeeds.callCount, 0);
      });
    }

    it('passes its failure reason through and audits it', async () => {
      const p = await boot(strategy('exp', { verify: () => ({ ok: false, reason: 'expired' }) }));
      failure(await request(p), 'expired');
      assert.ok(p.events.all().some((e) => e.outcome === 'failure' && e.reason === 'expired' && e.strategy === 'exp'));
    });

    it('passes its throttled answer through, with 1 for a delay that is not usable', async () => {
      let delay: number | undefined;
      const p = await boot(strategy('busy', { verify: () => ({ ok: false, reason: 'throttled', retryAfterSeconds: delay }) }));
      for (const [given, answered] of [
        [7, 7],
        [undefined, 1],
        [0, 1],
        [-3, 1],
        [1.5, 1],
        [Number.NaN, 1],
      ]) {
        delay = given;
        assert.strictEqual(failure(await request(p), 'throttled').retryAfterSeconds, answered, String(given));
      }
      assert.ok(p.events.all().every((e) => e.outcome === 'failure' && e.reason === 'throttled' && e.strategy === 'busy'));
    });
  });

  describe('the status of the identity', () => {
    const delegated = (onBehalfOf: IdentityRef, mode: 'inherit' | 'intersect' = 'inherit') => answering('agent', { identity: AGENT, delegation: { onBehalfOf, mode }, ceiling: { reason: 'out_of_scope' } });

    it('is asked of the identity a delegation acts for (D4)', async () => {
      const p = await boot(delegated(OWNER));
      const r = success(await request(p));
      assert.deepStrictEqual(r.identity, AGENT);
      assert.deepStrictEqual(r.delegation, { onBehalfOf: OWNER, mode: 'inherit' });
      assert.deepStrictEqual(p.identities.calls.status, [OWNER]);
    });

    it('refuses a delegation whose owner is banned, keeping the reason in audit (D4)', async () => {
      const p = await boot(delegated(OWNER));
      p.identities.setStatus(OWNER, { banned: true });
      failure(await request(p), 'invalid_credentials');
      assert.deepStrictEqual(refusals(p), ['banned']);
      assert.strictEqual(p.succeeds.callCount, 0);
    });

    it('is not asked of a service identity, which its strategy vouches for (D4b)', async () => {
      const p = await boot(answering('keys', { identity: SERVICE, method: 'jws' }), delegated(SERVICE, 'intersect'));
      assert.deepStrictEqual(success(await request(p)).identity, SERVICE);
      assert.deepStrictEqual(p.identities.calls.status, []);
    });

    it('is not asked for a delegation on behalf of a service identity (D4b)', async () => {
      const p = await boot(delegated(SERVICE, 'intersect'));
      success(await request(p));
      assert.deepStrictEqual(p.identities.calls.status, []);
    });

    it('is asked of every other subject type, so an unknown type fails closed (D4b)', async () => {
      const p = await boot(strategy('odd', { verify: (c) => ({ ok: true, identity: { type: tokenOf(c), id: OWNER.id }, method: 'token' }) }));
      p.identities.add({ type: 'customer', id: OWNER.id, login: 'c' });
      failure(await request(p, bearer('User')), 'invalid_credentials');
      assert.deepStrictEqual(refusals(p), ['unknown_identity']);
      success(await request(p, bearer('customer')));
      assert.deepStrictEqual(p.identities.calls.status, [
        { type: 'User', id: OWNER.id },
        { type: 'customer', id: OWNER.id },
      ]);
    });
  });

  describe('a login', () => {
    it('issues sessions only to user identities (D12)', async () => {
      const p = await boot(strategy('svc-login', { interactive: true, verify: () => ({ ok: true, identity: SERVICE, method: 'password' }) }));
      p.identities.add({ type: 'service', id: SERVICE.id, login: 'svc' });
      failure(await p.service.authenticate(bearer('x'), ctx()), 'invalid_credentials');
      assert.deepStrictEqual(refusals(p), ['non_user_session']);
      assert.deepStrictEqual(await p.sessions.storage.storedKeys(), []);
      assert.strictEqual(p.succeeds.callCount, 0);
    });

    it('answers invalid_credentials, not a rejection, when a store fails after the credentials verified (A02)', async () => {
      const p = await start();
      await seed(p);
      sinon.stub(p.identities, 'status').rejects(new RangeError('users store down'));
      failure(await login(p), 'invalid_credentials');
      assert.deepStrictEqual(
        failuresOf(p, 'login').map((e) => [e.reason, e.data]),
        [['store_error', { error: 'RangeError' }]],
      );
    });

    it('never puts the login, the password or the raw session id in events', async () => {
      const p = await start();
      await seed(p);
      await p.service.authenticate(pw(ALICE.login, WRONG), ctx());
      await p.service.authenticate(pw(NOBODY, WRONG), ctx());
      const r = success(await login(p));
      const json = JSON.stringify(p.events.all());
      for (const secret of [ALICE.login, NOBODY, ALICE.password, WRONG, r.session!.id]) assert.ok(!json.includes(secret), secret);
      assert.strictEqual(p.events.ofType('session.issue')[0].session, r.facts.sessionHandle);
    });

    describe('the assurance its strategy reports (D7)', () => {
      const mfaAt = new Date('2026-10-21T10:00:00Z');
      for (const [label, outcome, facts] of [
        ['aal2, without the time of a second factor', { assurance: 'aal2' }, ['aal2', undefined]],
        ['aal2 with the mfaAt it reports', { assurance: 'aal2', mfaAt }, ['aal2', mfaAt]],
        ['aal1', { assurance: 'aal1' }, ['aal1', undefined]],
        ['aal1 when it reports none', {}, ['aal1', undefined]],
      ] as [string, Partial<Ok>, unknown[]][]) {
        it(`is stored in the session: ${label}`, async () => {
          const p = await boot(strategy('passkey', { interactive: true, verify: () => ({ ok: true, identity: OWNER, method: 'webauthn', ...outcome }) }));
          const r = success(await p.service.authenticate(bearer('x'), ctx()));
          const stored = await p.sessions.restore(r.session!.id);
          for (const f of [r.facts, stored?.facts, (await p.service.principalOf(r)).authn]) assert.deepStrictEqual([f?.assurance, f?.mfaAt], facts);
          assert.deepStrictEqual([r.facts.method, r.facts.mfa], ['webauthn', []]);
        });
      }
    });
  });

  describe('a per-request credential', () => {
    it('gets no session and is audited as token.use or key.use', async () => {
      const p = await boot(answering('tok'), strategy('keys', { kinds: ['jws-assertion'], verify: () => ({ ok: true, identity: OWNER, method: 'jws' }) }));
      assert.strictEqual(success(await request(p)).session, undefined);
      success(await request(p, { kind: 'jws-assertion', jws: 'x' }));
      assert.deepStrictEqual(
        p.events.all().map((e) => `${e.type}:${e.strategy}`),
        ['token.use:tok', 'key.use:keys'],
      );
      assert.deepStrictEqual(await p.sessions.storage.storedKeys(), []);
    });

    it('passes ceiling and attributes through', async () => {
      const p = await boot(answering('tok', { ceiling: { permissions: ['file:read'] }, attributes: { profile: 'p1' } }));
      const r = success(await request(p));
      assert.deepStrictEqual([r.ceiling, r.attributes], [{ permissions: ['file:read'] }, { profile: 'p1' }]);
      assert.deepStrictEqual(r.facts, { method: 'token', strategy: 'tok', assurance: 'aal1', mfa: [] });
    });
  });

  describe('the tenant a strategy names', () => {
    it('binds the principal of a per-request credential', async () => {
      const p = await boot(answering('tok', { tenant: 'acme' }));
      const r = success(await request(p));
      assert.deepStrictEqual(r.facts, { method: 'token', strategy: 'tok', assurance: 'aal1', mfa: [], tenant: 'acme' });
      assert.strictEqual((await p.service.principalOf(r)).authn?.tenant, 'acme');
    });

    it("is ignored at an interactive login: the session's issuer binds it", async () => {
      const p = await boot(strategy('pw-tenant', { interactive: true, verify: () => ({ ok: true, identity: OWNER, method: 'password', tenant: 'acme' }) }));
      const r = success(await p.service.authenticate(bearer('x'), ctx()));
      assert.strictEqual(r.facts.tenant, undefined);
      assert.strictEqual((await p.service.principalOf(r)).authn?.tenant, undefined);
    });
  });

  describe('principalOf', () => {
    it('builds a per-request principal with authenticatedAt read at call time', async () => {
      const p = await boot(answering('tok', { ceiling: { reason: 'c' }, attributes: { profile: 'p1' } }));
      const r = success(await p.service.authenticate(bearer('x'), ctx({ now: new Date(0), purpose: 'request' })));
      const before = Date.now();
      const principal = await p.service.principalOf(r);
      assert.ok(principal.authn!.authenticatedAt.getTime() >= before);
      assert.deepStrictEqual(p.principals.calls.at(-1)!.extra, { ceiling: { reason: 'c' }, attributes: { profile: 'p1' } });
    });

    it('resolves the delegating identity to a principal through the same factory', async () => {
      const p = await boot(answering('agent', { identity: AGENT, delegation: { onBehalfOf: OWNER, mode: 'inherit' } }));
      const principal = await p.service.principalOf(success(await request(p)));
      assert.deepStrictEqual([principal.type, principal.onBehalfOf?.id, principal.delegation], ['agent', OWNER.id, 'inherit']);
      assert.deepStrictEqual(
        p.principals.calls.map((c) => c.id),
        [OWNER, AGENT],
      );
    });

    it('reads the facts from the session, and refuses a session that is gone', async () => {
      const p = await start();
      await seed(p);
      const now = new Date('2026-10-03T10:00:00Z');
      const r = success(await login(p, { now }));
      const principal = await p.service.principalOf(r);
      assert.strictEqual(principal.authn!.authenticatedAt.getTime(), now.getTime());
      assert.strictEqual(principal.authn!.sessionHandle, r.facts.sessionHandle);
      await p.sessions.revoke(r.session!);
      await assert.rejects(p.service.principalOf(r));
    });
  });
});
