import assert from 'node:assert/strict';
import 'mocha';
import { FakeStrategy, fakeHash } from '@spinajs/authn-testing';
import type { Configuration } from '@spinajs/configuration';
import type { IContainer } from '@spinajs/di';
import { ActionHook } from '@spinajs/hooks';
import type { ActionPattern, BeforeContext } from '@spinajs/hooks';

import { AuthnThrottle, DEFAULT_THROTTLE_PARAMS, MemoryAuthnThrottle, MfaPolicy, MfaStep } from '../../src/index.js';
import type { AuthenticationResult, AuthnContext, AuthnEvent, Credentials, ExternalSubject, IdentityRef, SessionHandle, StrategyOutcome, ThrottleFlow, ThrottleKey } from '../../src/index.js';
import { bind, buildCore, pinConfiguration } from '../behaviour/harness.js';
import type { CoreOptions, CoreParts, StrategySpec } from '../behaviour/harness.js';

const IP = '192.0.2.10';
const ALICE = { login: 'alice@example.test', password: 'Alice-Pass-1234' };
const WRONG = 'Wrong-Pass-9876';

class RecordingThrottle extends MemoryAuthnThrottle {
  readonly attempts: { keys: ThrottleKey[]; flow: ThrottleFlow }[] = [];
  readonly succeeds: { keys: ThrottleKey[]; flow: ThrottleFlow }[] = [];
  readonly peeks: { keys: ThrottleKey[]; flow: ThrottleFlow }[] = [];

  async peek(keys: readonly ThrottleKey[], flow: ThrottleFlow, ctx: AuthnContext) {
    this.peeks.push({ keys: [...keys], flow });
    return super.peek(keys, flow, ctx);
  }

  async attempt(keys: readonly ThrottleKey[], flow: ThrottleFlow, ctx: AuthnContext) {
    this.attempts.push({ keys: [...keys], flow });
    return super.attempt(keys, flow, ctx);
  }

  async succeed(keys: readonly ThrottleKey[], flow: ThrottleFlow) {
    this.succeeds.push({ keys: [...keys], flow });
    return super.succeed(keys, flow);
  }
}

const ctx = (over: Partial<AuthnContext> = {}): AuthnContext => ({ now: new Date(), ip: IP, purpose: 'login', ...over });
const pw = (login: string, password: string): Credentials => ({ kind: 'password', login, password });
const bearer = (token: string): Credentials => ({ kind: 'bearer', token });
const keyId = (k: ThrottleKey): string => `${k.kind}=${k.value}`;

type Failure = Extract<AuthenticationResult, { status: 'failure' }>;
type Success = Extract<AuthenticationResult, { status: 'success' }>;
type Pending = Extract<AuthenticationResult, { status: 'mfa_required' }>;

function failure(r: AuthenticationResult, reason: string): Failure {
  assert.strictEqual(r.status, 'failure', JSON.stringify(r));
  assert.strictEqual((r).reason, reason, JSON.stringify(r));
  return r;
}

function success(r: AuthenticationResult): Success {
  assert.strictEqual(r.status, 'success', JSON.stringify(r));
  return r;
}

const loginFailures = (p: CoreParts): AuthnEvent[] => p.events.all().filter((e) => e.outcome === 'failure');

const strategy = (name: string, opts: { kinds?: string[]; interactive?: boolean; keys?: (c: Credentials, x: AuthnContext) => ThrottleKey[]; verify: (c: Credentials) => StrategyOutcome | Promise<StrategyOutcome> }): FakeStrategy => new FakeStrategy({ name, kinds: opts.kinds ?? ['bearer'], interactive: opts.interactive ?? false, keys: opts.keys ?? (() => []), verify: opts.verify });

const spec = (s: FakeStrategy, listed = true): StrategySpec => ({ name: s.name, service: `Svc_${s.name.replace(/[^A-Za-z0-9]/g, '_')}`, instance: s, listed });

const tokenOf = (c: Credentials): string => String((c as { token?: unknown }).token ?? '');

describe('DefaultAuthnService', function () {
  this.timeout(30000);

  let parts: CoreParts | undefined;
  let throttle: RecordingThrottle | undefined;

  afterEach(async () => {
    await parts?.dispose();
    parts = undefined;
    throttle = undefined;
  });

  async function boot(strategies: FakeStrategy[] | undefined, opts: CoreOptions = {}, config = {}): Promise<CoreParts> {
    parts = await buildCore(config, {
      throttle: (_c: Configuration, k: IContainer) => (throttle = pinConfiguration(new RecordingThrottle(), k)),
      ...(strategies ? { strategies: strategies.map((s) => spec(s)) } : {}),
      ...opts,
    });
    return parts;
  }

  async function bootFails(strategies: FakeStrategy[] | undefined, opts: CoreOptions, ...parts: string[]): Promise<string> {
    let error: unknown;
    try {
      await boot(strategies, opts);
    } catch (e) {
      error = e;
    }
    assert.ok(error instanceof Error, 'the boot fails');
    for (const p of parts) assert.ok(error.message.includes(p), `${error.message} names ${p}`);
    return error.message;
  }

  const seedAlice = async (p: CoreParts, status = {}): Promise<IdentityRef> => {
    const id = p.identities.add({ login: ALICE.login, email: ALICE.login, status });
    await p.passwords.set(id, fakeHash(ALICE.password));
    return id;
  };

  describe('dispatch (D1)', () => {
    const OWNER: IdentityRef = { type: 'user', id: 'owner-1' };
    const isToken = (c: Credentials) => tokenOf(c).startsWith('spt_');
    const isJwt = (c: Credentials) => tokenOf(c).split('.').length === 3;
    const tokenLike = () =>
      strategy('token', {
        keys: (c, x) =>
          isToken(c)
            ? [
                { kind: 'account', value: 'tok:1' },
                { kind: 'account-ip', value: `tok:1|${x.ip ?? ''}` },
              ]
            : [],
        verify: (c) => (!isToken(c) ? { ok: false, reason: 'unsupported_credentials' } : tokenOf(c) === 'spt_good' ? { ok: true, identity: OWNER, method: 'token' } : { ok: false, reason: 'invalid_credentials' }),
      });
    const jwtLike = () =>
      strategy('jwt', {
        keys: (c, x) =>
          isJwt(c)
            ? [
                { kind: 'account', value: 'jwt:1' },
                { kind: 'account-ip', value: `jwt:1|${x.ip ?? ''}` },
              ]
            : [],
        verify: (c) => (!isJwt(c) ? { ok: false, reason: 'unsupported_credentials' } : tokenOf(c) === 'h.good.s' ? { ok: true, identity: OWNER, method: 'jwt' } : { ok: false, reason: 'invalid_credentials' }),
      });

    async function bootBearers(): Promise<{ p: CoreParts; token: FakeStrategy; jwt: FakeStrategy }> {
      const token = tokenLike();
      const jwt = jwtLike();
      const p = await boot([token, jwt]);
      p.identities.add({ id: OWNER.id, login: 'owner@example.test' });
      return { p, token, jwt };
    }

    it('sends each bearer value to the strategy whose format it has', async () => {
      const { p, token, jwt } = await bootBearers();
      assert.strictEqual(success(await p.service.authenticate(bearer('spt_good'), ctx({ purpose: 'request' }))).facts.strategy, 'token');
      assert.strictEqual(jwt.verifyCalls.length, 0, 'the jwt strategy never sees an spt_ value');
      assert.strictEqual(success(await p.service.authenticate(bearer('h.good.s'), ctx({ purpose: 'request' }))).facts.strategy, 'jwt');
      assert.strictEqual(token.verifyCalls.length, 2, 'the token strategy answered unsupported_credentials for the jwt');
      assert.strictEqual(jwt.verifyCalls.length, 1);
    });

    it('counts a failure once, with the union of the candidates keys and the ip', async () => {
      const { p } = await bootBearers();
      failure(await p.service.authenticate(bearer('h.bad.s'), ctx({ purpose: 'request' })), 'invalid_credentials');
      assert.deepStrictEqual(throttle!.peeks.map((x) => x.keys), throttle!.attempts.map((x) => x.keys));
      assert.strictEqual(throttle!.attempts.length, 1);
      assert.deepStrictEqual(throttle!.attempts[0].keys.map(keyId).sort(), ['account-ip=request:jwt:1|' + IP, 'account=request:jwt:1|' + IP, 'ip=' + IP].sort());
      assert.strictEqual(throttle!.attempts[0].flow, 'login');
    });

    it('deduplicates keys that several candidates give', async () => {
      const shared = (): ThrottleKey[] => [{ kind: 'account', value: 'same' }];
      const a = strategy('a', { keys: shared, verify: () => ({ ok: false, reason: 'unsupported_credentials' }) });
      const b = strategy('b', { keys: () => [...shared(), { kind: 'account', value: 'other' }], verify: () => ({ ok: false, reason: 'invalid_credentials' }) });
      const p = await boot([a, b]);
      await p.service.authenticate(bearer('x'), ctx({ ip: undefined }));
      assert.deepStrictEqual(throttle!.attempts[0].keys.map(keyId), ['account=request:same|', 'account=request:other|']);
    });

    it('does not pass an invalid_credentials answer on to the next candidate', async () => {
      const { p, jwt } = await bootBearers();
      failure(await p.service.authenticate(bearer('spt_bad'), ctx()), 'invalid_credentials');
      assert.strictEqual(jwt.verifyCalls.length, 0);
    });

    it('answers unsupported_credentials when every candidate does, after counting once', async () => {
      const { p, token, jwt } = await bootBearers();
      failure(await p.service.authenticate(bearer('opaque'), ctx()), 'unsupported_credentials');
      assert.strictEqual(token.verifyCalls.length + jwt.verifyCalls.length, 2);
      assert.strictEqual(throttle!.attempts.length, 1);
      assert.deepStrictEqual(throttle!.attempts[0].keys.map(keyId), ['ip=' + IP]);
      assert.strictEqual(throttle!.succeeds.length, 0);
      assert.ok(loginFailures(p).some((e) => e.reason === 'unsupported_credentials'));
    });

    it('answers unsupported_credentials without counting or asking for keys when no listed strategy takes the kind', async () => {
      const { p, token } = await bootBearers();
      failure(await p.service.authenticate({ kind: 'kit-unknown' }, ctx()), 'unsupported_credentials');
      assert.strictEqual(throttle!.attempts.length, 0);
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

  describe('strategy failures', () => {
    it('turns a throwing strategy into invalid_credentials and audits the error class only', async () => {
      const thrower = strategy('thrower', {
        verify: () => {
          throw new RangeError('bad token spt_secret_value');
        },
      });
      const next = strategy('next', { verify: () => ({ ok: true, identity: { type: 'user', id: 'u' }, method: 'token' }) });
      const p = await boot([thrower, next]);
      failure(await p.service.authenticate(bearer('spt_secret_value'), ctx()), 'invalid_credentials');
      assert.strictEqual(next.verifyCalls.length, 0, 'a throw is final');
      assert.strictEqual(throttle!.succeeds.length, 0);
      const e = loginFailures(p).find((x) => x.reason === 'strategy_error');
      assert.ok(e, JSON.stringify(p.events.all()));
      assert.deepStrictEqual(e.data, { error: 'RangeError' });
      assert.ok(!JSON.stringify(p.events.all()).includes('spt_secret_value'));
    });

    it('turns throwing or malformed throttle keys into invalid_credentials without verifying', async () => {
      const bad = [
        strategy('k1', {
          keys: () => {
            throw new Error('boom');
          },
          verify: () => ({ ok: true, identity: { type: 'user', id: 'u' }, method: 'token' }),
        }),
        strategy('k2', { keys: () => [{ kind: 'account', value: 7 as unknown as string }], verify: () => ({ ok: true, identity: { type: 'user', id: 'u' }, method: 'token' }) }),
      ];
      for (const s of bad) {
        const p = await boot([s]);
        failure(await p.service.authenticate(bearer('x'), ctx()), 'invalid_credentials');
        assert.strictEqual(s.verifyCalls.length, 0);
        assert.ok(loginFailures(p).some((e) => e.reason === 'strategy_error'));
        await p.dispose();
        parts = undefined;
      }
    });

    it('turns a success with neither or both of identity and external into invalid_credentials (D5)', async () => {
      const outcomes: StrategyOutcome[] = [
        { ok: true, method: 'token' },
        { ok: true, method: 'token', identity: { type: 'user', id: 'u' }, external: { provider: 'p', subject: 's' } },
        { ok: true, method: '', identity: { type: 'user', id: 'u' } },
        { ok: true, method: 'token', identity: { type: 'user', id: 'u' }, tenant: '' },
        { ok: false, reason: 'made_up' as never },
      ];
      for (const o of outcomes) {
        const p = await boot([strategy('odd', { verify: () => o })]);
        p.identities.add({ id: 'u', login: 'u@example.test' });
        failure(await p.service.authenticate(bearer('x'), ctx()), 'invalid_credentials');
        assert.ok(
          loginFailures(p).some((e) => e.reason === 'strategy_contract'),
          JSON.stringify(o),
        );
        assert.strictEqual(throttle!.succeeds.length, 0);
        await p.dispose();
        parts = undefined;
      }
    });

    it('passes a strategy failure reason through and audits it', async () => {
      const p = await boot([strategy('exp', { verify: () => ({ ok: false, reason: 'expired' }) })]);
      failure(await p.service.authenticate(bearer('x'), ctx()), 'expired');
      assert.ok(p.events.all().some((e) => e.outcome === 'failure' && e.reason === 'expired' && e.strategy === 'exp'));
    });

    it('passes a strategy throttled answer through with its retryAfterSeconds and audits it', async () => {
      const p = await boot([strategy('busy', { verify: () => ({ ok: false, reason: 'throttled', retryAfterSeconds: 1 }) })]);
      assert.strictEqual(failure(await p.service.authenticate(bearer('x'), ctx()), 'throttled').retryAfterSeconds, 1);
      assert.ok(p.events.all().some((e) => e.outcome === 'failure' && e.reason === 'throttled' && e.strategy === 'busy'));
    });

    it('answers a strategy throttled without a usable retryAfterSeconds as 1', async () => {
      for (const retryAfterSeconds of [undefined, 0, -3, 1.5, Number.NaN]) {
        const p = await boot([strategy('busy', { verify: () => ({ ok: false, reason: 'throttled', ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }) }) })]);
        assert.strictEqual(failure(await p.service.authenticate(bearer('x'), ctx()), 'throttled').retryAfterSeconds, 1, String(retryAfterSeconds));
        await p.dispose();
        parts = undefined;
      }
    });
  });

  describe('identity checks', () => {
    const AGENT: IdentityRef = { type: 'agent', id: 'agent-1' };

    async function bootAgent(ownerStatus: object): Promise<{ p: CoreParts; owner: IdentityRef }> {
      const owner: IdentityRef = { type: 'user', id: 'owner-1' };
      const s = strategy('agent', { verify: () => ({ ok: true, identity: AGENT, method: 'token', delegation: { onBehalfOf: owner, mode: 'inherit' }, ceiling: { reason: 'out_of_scope' } }) });
      const p = await boot([s]);
      p.identities.add({ id: owner.id, login: 'owner@example.test', status: ownerStatus });
      return { p, owner };
    }

    it('checks the status of the identity a delegation acts for (D4)', async () => {
      const { p, owner } = await bootAgent({});
      const r = success(await p.service.authenticate(bearer('x'), ctx({ purpose: 'request' })));
      assert.deepStrictEqual(r.identity, AGENT);
      assert.deepStrictEqual(r.delegation, { onBehalfOf: owner, mode: 'inherit' });
      assert.deepStrictEqual(p.identities.calls.status, [owner]);
    });

    it('refuses a delegation whose owner is banned, keeping the reason in audit (D4)', async () => {
      const { p } = await bootAgent({ banned: true });
      failure(await p.service.authenticate(bearer('x'), ctx({ purpose: 'request' })), 'invalid_credentials');
      assert.ok(loginFailures(p).some((e) => e.reason === 'banned'));
      assert.strictEqual(throttle!.succeeds.length, 0);
    });

    it('refuses an unknown identity with invalid_credentials', async () => {
      const p = await boot([strategy('ghost', { verify: () => ({ ok: true, identity: { type: 'user', id: 'nobody' }, method: 'token' }) })]);
      failure(await p.service.authenticate(bearer('x'), ctx()), 'invalid_credentials');
      assert.ok(loginFailures(p).some((e) => e.reason === 'unknown_identity'));
    });

    it('asks no status for a service identity, which its strategy vouches for (D4b)', async () => {
      const svc: IdentityRef = { type: 'service', id: 'svc-1' };
      const p = await boot([strategy('keys', { kinds: ['jws-assertion'], verify: () => ({ ok: true, identity: svc, method: 'jws' }) })]);
      assert.deepStrictEqual(success(await p.service.authenticate({ kind: 'jws-assertion', jws: 'x' }, ctx({ purpose: 'request' }))).identity, svc);
      assert.deepStrictEqual(p.identities.calls.status, []);
    });

    it('asks no status for a delegation on behalf of a service identity (D4b)', async () => {
      const owner: IdentityRef = { type: 'service', id: 'svc-1' };
      const p = await boot([strategy('agent', { verify: () => ({ ok: true, identity: AGENT, method: 'token', delegation: { onBehalfOf: owner, mode: 'intersect' } }) })]);
      success(await p.service.authenticate(bearer('x'), ctx({ purpose: 'request' })));
      assert.deepStrictEqual(p.identities.calls.status, []);
    });

    it('asks the status of every subject type but service and agent, so an unknown type fails closed (D4b)', async () => {
      const p = await boot([strategy('odd', { verify: (c) => ({ ok: true, identity: { type: tokenOf(c), id: 'u-1' }, method: 'token' }) })]);
      p.identities.add({ id: 'u-1', login: 'u' });
      p.identities.add({ type: 'customer', id: 'u-1', login: 'c' });
      failure(await p.service.authenticate(bearer('User'), ctx({ purpose: 'request' })), 'invalid_credentials');
      assert.ok(loginFailures(p).some((e) => e.reason === 'unknown_identity'));
      success(await p.service.authenticate(bearer('customer'), ctx({ purpose: 'request' })));
      assert.deepStrictEqual(p.identities.calls.status, [
        { type: 'User', id: 'u-1' },
        { type: 'customer', id: 'u-1' },
      ]);
    });

    it('issues sessions only to user identities (D12)', async () => {
      const svc: IdentityRef = { type: 'service', id: 'svc-1' };
      const p = await boot([strategy('svc-login', { kinds: ['password'], interactive: true, verify: () => ({ ok: true, identity: svc, method: 'password' }) })]);
      p.identities.add({ type: 'service', id: svc.id, login: 'svc' });
      failure(await p.service.authenticate(pw('svc', 'x'), ctx()), 'invalid_credentials');
      assert.ok(loginFailures(p).some((e) => e.reason === 'non_user_session'));
      assert.deepStrictEqual(await p.sessions.storage.storedKeys(), []);
      assert.strictEqual(throttle!.succeeds.length, 0);
    });
  });

  describe('linking', () => {
    const subject = (over: object = {}) => ({ provider: 'kit-idp', subject: 'sub-1', email: ALICE.login, emailVerified: true, ...over });
    const external = { kind: 'external', provider: 'kit-idp', payload: { subject: 'sub-1' } } as Credentials;

    async function bootLinking(linking: object, sub = subject()): Promise<CoreParts> {
      const p = await boot(undefined, {}, { authn: { linking } });
      p.externalSubjects.set(sub.subject, sub);
      return p;
    }

    it('reads authn.linking when it decides, not at boot', async () => {
      const p = await bootLinking({}, subject({ email: 'new@example.test' }));
      p.identities.provision = async (ext: ExternalSubject) => p.identities.add({ login: ext.email ?? ext.subject, email: ext.email });
      p.configuration.set('authn.linking.jit', true);
      assert.strictEqual((await p.service.authenticate(external, ctx())).status, 'success');
    });

    it('logs a linked subject in as its identity', async () => {
      const p = await bootLinking({});
      const a = await seedAlice(p);
      await p.links.link(a, subject());
      assert.deepStrictEqual(success(await p.service.authenticate(external, ctx())).identity, a);
    });

    it('links by verified email only when authn.linking.byVerifiedEmail is on', async () => {
      let p = await bootLinking({});
      await seedAlice(p);
      failure(await p.service.authenticate(external, ctx()), 'not_linked');
      await p.dispose();
      p = await bootLinking({ byVerifiedEmail: true }, subject({ emailVerified: false }));
      await seedAlice(p);
      failure(await p.service.authenticate(external, ctx()), 'not_linked');
      await p.dispose();
      p = await bootLinking({ byVerifiedEmail: true });
      const a = await seedAlice(p);
      assert.deepStrictEqual(success(await p.service.authenticate(external, ctx())).identity, a);
      assert.strictEqual(p.links.links.length, 1);
      assert.ok(p.events.all().some((e) => e.type === 'identity.link' && e.outcome === 'success'));
    });

    it('matches a verified email against the stored email, never a login name (I1)', async () => {
      const p = await bootLinking({ byVerifiedEmail: true }, subject({ email: 'boss@corp.test' }));
      p.identities.add({ login: 'boss@corp.test', email: 'real-boss@other.test' });
      failure(await p.service.authenticate(external, ctx()), 'not_linked');
      assert.strictEqual(p.links.links.length, 0);
      assert.deepStrictEqual(await p.sessions.storage.storedKeys(), []);
    });

    it('matches the stored email without regard to case', async () => {
      const p = await bootLinking({ byVerifiedEmail: true }, subject({ email: 'alice@example.test' }));
      const a = p.identities.add({ login: 'alice', email: 'Alice@Example.test' });
      assert.deepStrictEqual(success(await p.service.authenticate(external, ctx())).identity, a);
      assert.strictEqual(p.links.links.length, 1);
    });

    it('folds ASCII letters only: the Kelvin sign does not match k (task 6 R2)', async () => {
      const p = await bootLinking({ byVerifiedEmail: true }, subject({ email: 'Kim@corp.test' }));
      p.identities.add({ login: 'kim', email: 'kim@corp.test' });
      failure(await p.service.authenticate(external, ctx()), 'not_linked');
      assert.strictEqual(p.links.links.length, 0);
    });

    it('does not match an identity that has no stored email', async () => {
      const p = await bootLinking({ byVerifiedEmail: true });
      p.identities.add({ login: ALICE.login });
      failure(await p.service.authenticate(external, ctx()), 'not_linked');
      assert.strictEqual(p.links.links.length, 0);
    });

    it('fails closed when the stored email cannot be read', async () => {
      const p = await bootLinking({ byVerifiedEmail: true });
      await seedAlice(p);
      p.identities.display = async () => {
        throw new RangeError('store down');
      };
      failure(await p.service.authenticate(external, ctx()), 'invalid_credentials');
      assert.strictEqual(p.links.links.length, 0);
      assert.ok(loginFailures(p).some((e) => e.reason === 'store_error' && (e.data as { error?: string } | undefined)?.error === 'RangeError'));
    });

    it('creates no link for an identity whose status refuses the login', async () => {
      const p = await bootLinking({ byVerifiedEmail: true });
      await seedAlice(p, { banned: true });
      failure(await p.service.authenticate(external, ctx()), 'invalid_credentials');
      assert.strictEqual(p.links.links.length, 0);
    });

    it('provisions an unlinked subject when authn.linking.jit is on', async () => {
      const p = await bootLinking({ jit: true }, subject({ email: 'new@example.test' }));
      const r = success(await p.service.authenticate(external, ctx()));
      assert.strictEqual(p.identities.calls.provision.length, 1);
      assert.deepStrictEqual(p.links.links[0].identity, r.identity);
    });

    it('links a just provisioned identity even when its status refuses, so a retry does not provision again', async () => {
      const p = await bootLinking({ jit: true }, subject({ email: 'new@example.test' }));
      let provisioned = 0;
      p.identities.provision = async (ext: ExternalSubject) => {
        provisioned++;
        return p.identities.add({ login: ext.email ?? ext.subject, email: ext.email, status: { active: false } });
      };
      failure(await p.service.authenticate(external, ctx()), 'invalid_credentials');
      failure(await p.service.authenticate(external, ctx()), 'invalid_credentials');
      assert.strictEqual(provisioned, 1);
      assert.strictEqual(p.links.links.length, 1);
      assert.ok(loginFailures(p).every((e) => e.reason === 'inactive'));
    });

    describe("the provider's own switches (K6)", () => {
      type Switches = { jit: boolean; byVerifiedEmail: boolean };
      const ON: Switches = { jit: true, byVerifiedEmail: true };

      /** The kit external strategy over `sub`, with `linkingFor` replaced by `own` (undefined: no method at all). */
      async function bootOwn(own: ((e: ExternalSubject) => Switches) | undefined, sub = subject()) {
        const subjects = new Map([[sub.subject, sub]]);
        const s = FakeStrategy.external({ provider: 'kit-idp', subjects });
        const seen: ExternalSubject[] = [];
        Object.defineProperty(s, 'linkingFor', {
          value: own
            ? (e: ExternalSubject) => {
                seen.push(e);
                return own(e);
              }
            : undefined,
        });
        const p = await boot([s], {}, { authn: { linking: ON } });
        return { p, seen };
      }

      it('neither provisions nor links by email for a strategy without linkingFor, whatever authn.linking says', async () => {
        const { p } = await bootOwn(undefined);
        await seedAlice(p);
        failure(await p.service.authenticate(external, ctx()), 'not_linked');
        assert.strictEqual(p.identities.calls.provision.length, 0);
        assert.strictEqual(p.links.links.length, 0);
      });

      it("needs the provider's jit switch to provision and its byVerifiedEmail switch to link by email", async () => {
        let { p, seen } = await bootOwn(() => ({ jit: false, byVerifiedEmail: false }));
        await seedAlice(p);
        failure(await p.service.authenticate(external, ctx()), 'not_linked');
        assert.deepStrictEqual(seen, [subject()], 'linkingFor gets the subject');
        await p.dispose();

        ({ p } = await bootOwn(() => ({ jit: true, byVerifiedEmail: false })));
        const a = await seedAlice(p);
        const r = success(await p.service.authenticate(external, ctx()));
        assert.notDeepStrictEqual(r.identity, a, 'provisioned, not linked to the identity with that email');
        assert.strictEqual(p.identities.calls.provision.length, 1);
        await p.dispose();

        ({ p } = await bootOwn(() => ({ jit: false, byVerifiedEmail: true })));
        const b = await seedAlice(p);
        assert.deepStrictEqual(success(await p.service.authenticate(external, ctx())).identity, b);
        assert.strictEqual(p.identities.calls.provision.length, 0);
      });

      it('takes a linkingFor that throws or answers non-booleans as both off', async () => {
        for (const own of [
          (): Switches => {
            throw new Error('boom');
          },
          () => ({ jit: 'yes', byVerifiedEmail: 1 }) as unknown as Switches,
          () => null as unknown as Switches,
        ]) {
          const { p } = await bootOwn(own);
          await seedAlice(p);
          failure(await p.service.authenticate(external, ctx()), 'not_linked');
          assert.strictEqual(p.identities.calls.provision.length, 0);
          await p.dispose();
        }
        parts = undefined;
      });

      it('still logs in an already linked subject without asking the switches', async () => {
        const { p, seen } = await bootOwn(() => ({ jit: false, byVerifiedEmail: false }));
        const a = await seedAlice(p);
        await p.links.link(a, subject());
        assert.deepStrictEqual(success(await p.service.authenticate(external, ctx())).identity, a);
        assert.strictEqual(seen.length, 0);
      });
    });

    it('answers not_linked without a link store', async () => {
      const p = await boot(undefined, { omit: ['IdentityLinkStore'] }, { authn: { linking: { jit: true } } });
      p.externalSubjects.set('sub-1', subject());
      failure(await p.service.authenticate(external, ctx()), 'not_linked');
    });
  });

  describe('login hooks: authn.login.identified', () => {
    const subject = (over: object = {}) => ({ provider: 'kit-idp', subject: 'sub-1', email: ALICE.login, emailVerified: true, ...over });
    const external = { kind: 'external', provider: 'kit-idp', payload: { subject: 'sub-1' } } as Credentials;

    interface HookCall {
      readonly hook: string;
      readonly identity: IdentityRef;
      readonly external: ExternalSubject | undefined;
      readonly sessionsAtCall: number;
    }

    /** Two hooks in registration order; `failing` names the one that throws. */
    async function bootHooks(o: { linking?: object; failing?: 'first' | 'second'; strategies?: FakeStrategy[] } = {}) {
      const calls: HookCall[] = [];
      let p!: CoreParts;
      class Recording extends ActionHook<'authn.login.identified'> {
        readonly actions: readonly ActionPattern[] = ['authn.login.identified'];
        constructor(private readonly label: 'first' | 'second') {
          super();
        }
        async before(c: BeforeContext<'authn.login.identified'>): Promise<void> {
          calls.push({ hook: this.label, identity: c.input.identity, external: c.input.external, sessionsAtCall: (await p.sessions.storage.storedKeys()).length });
          if (o.failing === this.label) throw new RangeError('group sync down');
        }
      }
      class FirstHook extends Recording {}
      class SecondHook extends Recording {}
      p = await boot(o.strategies, { hooks: [new FirstHook('first'), new SecondHook('second')] }, { authn: { linking: o.linking ?? {} } });
      p.externalSubjects.set('sub-1', subject());
      return { p, calls };
    }

    it('runs every hook with the identity and the mapped subject before the session is issued', async () => {
      const { p, calls } = await bootHooks();
      const a = await seedAlice(p);
      await p.links.link(a, subject());
      const r = success(await p.service.authenticate(external, ctx()));
      assert.deepStrictEqual(r.identity, a);
      assert.deepStrictEqual(
        calls.map((c) => c.hook),
        ['first', 'second'],
      );
      for (const c of calls) {
        assert.deepStrictEqual(c.identity, a);
        assert.deepStrictEqual(c.external, subject());
        assert.strictEqual(c.sessionsAtCall, 0, 'no session exists while a hook runs');
      }
      assert.strictEqual(throttle!.succeeds.length, 1);
    });

    it('runs for a password login too, without an external subject', async () => {
      const { p, calls } = await bootHooks();
      const a = await seedAlice(p);
      success(await p.service.authenticate(pw(ALICE.login, ALICE.password), ctx()));
      assert.deepStrictEqual(
        calls.map((c) => [c.hook, c.identity, c.external]),
        [
          ['first', a, undefined],
          ['second', a, undefined],
        ],
      );
    });

    for (const failing of ['first', 'second'] as const) {
      it(`a throwing ${failing} hook fails the login: no session, no success event, no throttle reset`, async () => {
        const { p, calls } = await bootHooks({ failing });
        const a = await seedAlice(p);
        await p.links.link(a, subject());
        failure(await p.service.authenticate(external, ctx()), 'invalid_credentials');
        assert.deepStrictEqual(
          calls.map((c) => c.hook),
          failing === 'first' ? ['first'] : ['first', 'second'],
        );
        assert.deepStrictEqual(await p.sessions.storage.storedKeys(), []);
        assert.strictEqual(throttle!.succeeds.length, 0);
        assert.ok(!p.events.all().some((e) => e.outcome === 'success'), JSON.stringify(p.events.all()));
        const refused = loginFailures(p);
        assert.strictEqual(refused.length, 1);
        const hook = failing === 'first' ? 'FirstHook' : 'SecondHook';
        assert.deepStrictEqual({ type: refused[0].type, reason: refused[0].reason, strategy: refused[0].strategy, identity: refused[0].identity, data: refused[0].data }, { type: 'login', reason: 'hook_error', strategy: 'fake-idp', identity: a, data: { hook, failure: 'error' } });
      });
    }

    it('a throwing hook issues no pending session either', async () => {
      const { p } = await bootHooks({ failing: 'first' });
      const a = await seedAlice(p);
      p.step.enrol(a);
      await p.links.link(a, subject());
      failure(await p.service.authenticate(external, ctx()), 'invalid_credentials');
      assert.deepStrictEqual(await p.sessions.storage.storedKeys(), []);
      assert.ok(!p.events.all().some((e) => e.type === 'mfa.challenge'));
    });

    it('a hook class that cannot be built fails the boot, not a login', async () => {
      class Broken extends ActionHook {
        readonly actions: readonly ActionPattern[] = ['authn.login.identified'];
        constructor() {
          super();
          throw new TypeError('cannot build');
        }
      }
      await assert.rejects(boot(undefined, { register: (c) => c.register(Broken).as(ActionHook) }), /Broken/);
    });

    it('a login a hook refuses creates no link by verified email', async () => {
      const { p } = await bootHooks({ linking: { byVerifiedEmail: true }, failing: 'second' });
      await seedAlice(p);
      failure(await p.service.authenticate(external, ctx()), 'invalid_credentials');
      assert.strictEqual(p.links.links.length, 0);
      assert.ok(!p.events.all().some((e) => e.type === 'identity.link'));
    });

    it('runs no hook when the status refuses the identity or the subject is not linked', async () => {
      const { p, calls } = await bootHooks();
      const a = await seedAlice(p, { banned: true });
      failure(await p.service.authenticate(external, ctx()), 'not_linked');
      await p.links.link(a, subject());
      failure(await p.service.authenticate(external, ctx()), 'invalid_credentials');
      assert.strictEqual(calls.length, 0);
    });

    it('runs no hook for a per-request outcome, identity or external', async () => {
      const OWNER: IdentityRef = { type: 'user', id: 'owner-1' };
      const perRequest = strategy('jwt', { verify: (c) => (tokenOf(c) === 'ext' ? { ok: true, external: { provider: 'kit-idp', subject: 'sub-1' }, method: 'jwt' } : { ok: true, identity: OWNER, method: 'jwt' }) });
      const { p, calls } = await bootHooks({ strategies: [perRequest] });
      p.identities.add({ id: OWNER.id, login: 'owner@example.test' });
      const a = await seedAlice(p);
      await p.links.link(a, subject());
      assert.deepStrictEqual(success(await p.service.authenticate(bearer('ext'), ctx({ purpose: 'request' }))).identity, a);
      success(await p.service.authenticate(bearer('own'), ctx({ purpose: 'request' })));
      assert.strictEqual(calls.length, 0);
    });
  });

  describe('results and events', () => {
    it('gives a per-request success no session and audits token.use or key.use', async () => {
      const id: IdentityRef = { type: 'user', id: 'u-1' };
      const tok = strategy('tok', { verify: () => ({ ok: true, identity: id, method: 'token' }) });
      const keys = strategy('keys', { kinds: ['jws-assertion'], verify: () => ({ ok: true, identity: id, method: 'jws' }) });
      const p = await boot([tok, keys], {});
      p.identities.add({ id: id.id, login: 'u' });
      const r = success(await p.service.authenticate(bearer('x'), ctx({ purpose: 'request' })));
      assert.strictEqual(r.session, undefined);
      success(await p.service.authenticate({ kind: 'jws-assertion', jws: 'x' }, ctx({ purpose: 'request' })));
      assert.deepStrictEqual(
        p.events.all().map((e) => `${e.type}:${e.strategy}`),
        ['token.use:tok', 'key.use:keys'],
      );
      assert.deepStrictEqual(await p.sessions.storage.storedKeys(), []);
    });

    it('never puts the login, the password or the raw session id in events', async () => {
      const p = await boot(undefined);
      await seedAlice(p);
      await p.service.authenticate(pw(ALICE.login, WRONG), ctx());
      await p.service.authenticate(pw('nobody@example.test', WRONG), ctx());
      const r = success(await p.service.authenticate(pw(ALICE.login, ALICE.password), ctx()));
      const json = JSON.stringify(p.events.all());
      for (const secret of [ALICE.login, 'nobody@example.test', ALICE.password, WRONG, r.session!.id]) assert.ok(!json.includes(secret), secret);
      const issue = p.events.all().find((e) => e.type === 'session.issue');
      assert.strictEqual(issue?.session, r.facts.sessionHandle);
    });

    it('passes ceiling, delegation and attributes through', async () => {
      const id: IdentityRef = { type: 'user', id: 'u-1' };
      const p = await boot([strategy('tok', { verify: () => ({ ok: true, identity: id, method: 'token', ceiling: { permissions: ['file:read'] }, attributes: { profile: 'p1' } }) })]);
      p.identities.add({ id: id.id, login: 'u' });
      const r = success(await p.service.authenticate(bearer('x'), ctx({ purpose: 'request' })));
      assert.deepStrictEqual(r.ceiling, { permissions: ['file:read'] });
      assert.deepStrictEqual(r.attributes, { profile: 'p1' });
      assert.deepStrictEqual(r.facts, { method: 'token', strategy: 'tok', assurance: 'aal1', mfa: [] });
    });

    it('binds a per-request principal to the tenant its strategy names', async () => {
      const id: IdentityRef = { type: 'user', id: 'u-1' };
      const p = await boot([strategy('tok', { verify: () => ({ ok: true, identity: id, method: 'token', tenant: 'acme' }) })]);
      p.identities.add({ id: id.id, login: 'u' });
      const r = success(await p.service.authenticate(bearer('x'), ctx({ purpose: 'request' })));
      assert.deepStrictEqual(r.facts, { method: 'token', strategy: 'tok', assurance: 'aal1', mfa: [], tenant: 'acme' });
      assert.strictEqual((await p.service.principalOf(r)).authn?.tenant, 'acme');
    });

    it("ignores the tenant of an interactive strategy: the session's issuer binds it", async () => {
      const id: IdentityRef = { type: 'user', id: 'u-2' };
      const p = await boot([strategy('pw-tenant', { kinds: ['password'], interactive: true, verify: () => ({ ok: true, identity: id, method: 'password', tenant: 'acme' }) })]);
      p.identities.add({ id: id.id, login: 'u2' });
      const r = success(await p.service.authenticate(pw('u2', 'x'), ctx()));
      assert.strictEqual(r.facts.tenant, undefined);
      assert.strictEqual((await p.service.principalOf(r)).authn?.tenant, undefined);
    });

    it('answers invalid_credentials and false, not a rejection, when a store fails after the credentials verified (A02)', async () => {
      const p = await boot(undefined);
      const a = await seedAlice(p);
      const session = await p.sessions.issue(a, { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date() });
      p.identities.status = async () => {
        throw new RangeError('users store down');
      };
      failure(await p.service.authenticate(pw(ALICE.login, ALICE.password), ctx()), 'invalid_credentials');
      assert.strictEqual(await p.service.reauthenticate(session, pw(ALICE.login, ALICE.password), ctx({ purpose: 'reauth', session })), false);
      assert.deepStrictEqual(
        p.events
          .all()
          .filter((x) => x.outcome === 'failure')
          .map((x) => `${x.type}:${x.reason}:${String(x.data?.error)}`),
        ['login:store_error:RangeError', 'reauth:store_error:RangeError'],
      );
    });
  });

  /** The identity keys of the mfa and reauth flows (D14). */
  const identityKeys = (id: IdentityRef, ip: string | undefined): string[] => [`account=${id.id}`, `account-ip=${id.id}|${ip ?? ''}`, ...(ip ? [`ip=${ip}`] : [])];
  const flowCalls = (calls: { keys: ThrottleKey[]; flow: ThrottleFlow }[], flow: ThrottleFlow): string[][] => calls.filter((x) => x.flow === flow).map((x) => x.keys.map(keyId));

  describe('reauthenticate', () => {
    const NOW = new Date('2026-10-03T10:00:00Z');

    async function signedIn(p: CoreParts): Promise<{ a: IdentityRef; session: SessionHandle }> {
      const a = await seedAlice(p);
      const r = success(await p.service.authenticate(pw(ALICE.login, ALICE.password), ctx()));
      return { a, session: r.session! };
    }

    const again = (p: CoreParts, session: SessionHandle, c: Credentials, over: Partial<AuthnContext> = {}) => p.service.reauthenticate(session, c, ctx({ purpose: 'reauth', session, ...over }));

    it('answers true for the session identity, counts the reauth flow and changes no session (D14)', async () => {
      const p = await boot(undefined);
      const { a, session } = await signedIn(p);
      const before = await p.sessions.restore(session.id);
      p.events.clear();
      assert.strictEqual(await again(p, session, pw(ALICE.login, ALICE.password)), true);
      assert.deepStrictEqual(flowCalls(throttle!.attempts, 'reauth'), [identityKeys(a, IP)]);
      assert.deepStrictEqual(flowCalls(throttle!.succeeds, 'reauth'), [identityKeys(a, IP)]);
      assert.deepStrictEqual((await p.sessions.restore(session.id))?.facts, before!.facts);
      assert.deepStrictEqual(
        p.events.all().map((e) => `${e.type}:${e.outcome}:${e.identity?.id}`),
        [`reauth:success:${a.id}`],
      );
      assert.ok(!JSON.stringify(p.events.all()).includes(ALICE.password));
    });

    it("answers false for another identity's correct password", async () => {
      const p = await boot(undefined);
      const { session } = await signedIn(p);
      const bob = p.identities.add({ login: 'bob@example.test' });
      await p.passwords.set(bob, fakeHash('Bob-Pass-2345x'));
      assert.strictEqual(await again(p, session, pw('bob@example.test', 'Bob-Pass-2345x')), false);
      assert.ok(p.events.all().some((e) => e.type === 'reauth' && e.outcome === 'failure' && e.reason === 'other_identity'));
      assert.deepStrictEqual(flowCalls(throttle!.succeeds, 'reauth'), []);
    });

    it('answers false once the reauth account key is spent, verifying nothing, and audits throttle.block', async () => {
      const p = await boot(undefined);
      const { session } = await signedIn(p);
      const local = p.strategies[0].instance as FakeStrategy;
      for (let i = 0; i < 3; i++) assert.strictEqual(await again(p, session, pw(ALICE.login, WRONG), { now: NOW }), false);
      const calls = local.verifyCalls.length;
      assert.strictEqual(await again(p, session, pw(ALICE.login, ALICE.password), { now: NOW }), false);
      assert.strictEqual(local.verifyCalls.length, calls, 'nothing verified');
      assert.strictEqual(p.events.all().filter((e) => e.type === 'throttle.block').length, 1);
      assert.strictEqual(await again(p, session, pw(ALICE.login, ALICE.password), { now: new Date(NOW.getTime() + 1000) }), true);
    });

    it('answers false for a pending, a revoked or an unknown session without counting', async () => {
      const p = await boot(undefined);
      const a = await seedAlice(p);
      p.step.enrol(a);
      const r = await p.service.authenticate(pw(ALICE.login, ALICE.password), ctx());
      const pending = (r as Pending).pending;
      assert.strictEqual(await again(p, pending, pw(ALICE.login, ALICE.password)), false);
      assert.strictEqual(await again(p, { id: 'no-such-session', state: 'active' }, pw(ALICE.login, ALICE.password)), false);
      assert.deepStrictEqual(flowCalls(throttle!.attempts, 'reauth'), []);
    });

    it("answers false on an impersonation session, even for the target's own password, without counting (M6)", async () => {
      const p = await boot(undefined);
      const a = await seedAlice(p);
      const admin = p.identities.add({ login: 'admin@example.test' });
      const session = await p.sessions.issue(a, { method: 'password', strategy: 'local', assurance: 'aal2', mfa: ['fake'], authenticatedAt: new Date(), impersonator: admin });
      const local = p.strategies[0].instance as FakeStrategy;
      assert.strictEqual(await again(p, session, pw(ALICE.login, ALICE.password)), false);
      assert.deepStrictEqual(flowCalls(throttle!.attempts, 'reauth'), []);
      assert.strictEqual(local.verifyCalls.length, 0);
      assert.ok(p.events.all().some((e) => e.type === 'reauth' && e.outcome === 'failure' && e.reason === 'impersonation' && e.identity?.id === a.id));
    });

    it('answers false when the identity status now refuses', async () => {
      const p = await boot(undefined);
      const { a, session } = await signedIn(p);
      p.identities.setStatus(a, { banned: true });
      assert.strictEqual(await again(p, session, pw(ALICE.login, ALICE.password)), false);
      assert.ok(p.events.all().some((e) => e.type === 'reauth' && e.reason === 'banned'));
      assert.deepStrictEqual(flowCalls(throttle!.succeeds, 'reauth'), []);
    });

    it('takes no per-request credential as a re-authentication', async () => {
      const p = await boot(undefined);
      const { a, session } = await signedIn(p);
      p.tokens.set('kit-token', a);
      assert.strictEqual(await again(p, session, bearer('kit-token')), false);
      assert.strictEqual((p.strategies[1].instance as FakeStrategy).verifyCalls.length, 0);
    });

    it('binds a delegation or an external outcome to the session identity only through its own link', async () => {
      let alice: IdentityRef | undefined;
      const outcomes: Record<string, StrategyOutcome> = {
        linked: { ok: true, external: { provider: 'kit-idp', subject: 'sub-alice' }, method: 'oidc' },
        unlinked: { ok: true, external: { provider: 'kit-idp', subject: 'sub-none' }, method: 'oidc' },
        other: { ok: true, external: { provider: 'kit-idp', subject: 'sub-bob' }, method: 'oidc' },
      };
      const s = strategy('pwstub', {
        kinds: ['password'],
        interactive: true,
        verify: (c) => {
          const which = String((c as { password?: unknown }).password);
          if (which === 'delegation') return { ok: true, identity: alice!, method: 'password', delegation: { onBehalfOf: alice!, mode: 'inherit' } };
          return outcomes[which] ?? { ok: false, reason: 'invalid_credentials' };
        },
      });
      const p = await boot([s]);
      alice = await seedAlice(p);
      const bob = p.identities.add({ login: 'bob@example.test' });
      await p.links.link(alice, { provider: 'kit-idp', subject: 'sub-alice' });
      await p.links.link(bob, { provider: 'kit-idp', subject: 'sub-bob' });
      const session = await p.sessions.issue(alice, { method: 'password', strategy: 'pwstub', assurance: 'aal1', mfa: [], authenticatedAt: new Date() });
      assert.strictEqual(await again(p, session, pw(ALICE.login, 'linked')), true);
      for (const which of ['delegation', 'unlinked', 'other']) assert.strictEqual(await again(p, session, pw(ALICE.login, which)), false, which);
      assert.deepStrictEqual(
        p.events
          .all()
          .filter((e) => e.type === 'reauth')
          .map((e) => `${e.outcome}:${e.reason}`),
        ['success:undefined', 'failure:other_identity', 'failure:other_identity', 'failure:other_identity'],
      );
    });

    it('answers false when the strategy throws, auditing the error class only', async () => {
      const boom = strategy('local', {
        kinds: ['password'],
        interactive: true,
        verify: () => {
          throw new TypeError(`bad ${ALICE.password}`);
        },
      });
      const p = await boot([boom]);
      const a = await seedAlice(p);
      const session = await p.sessions.issue(a, { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date() });
      assert.strictEqual(await again(p, session, pw(ALICE.login, ALICE.password)), false);
      const e = p.events.all().find((x) => x.type === 'reauth');
      assert.deepStrictEqual({ reason: e?.reason, data: e?.data }, { reason: 'strategy_error', data: { error: 'TypeError' } });
    });
  });

  describe('principalOf', () => {
    it('builds a per-request principal with authenticatedAt read at call time', async () => {
      const id: IdentityRef = { type: 'user', id: 'u-1' };
      const p = await boot([strategy('tok', { verify: () => ({ ok: true, identity: id, method: 'token', ceiling: { reason: 'c' }, attributes: { profile: 'p1' } }) })]);
      p.identities.add({ id: id.id, login: 'u' });
      const r = success(await p.service.authenticate(bearer('x'), ctx({ now: new Date(0), purpose: 'request' })));
      const before = Date.now();
      const principal = await p.service.principalOf(r);
      assert.ok(principal.authn!.authenticatedAt.getTime() >= before);
      const call = p.principals.calls.at(-1)!;
      assert.deepStrictEqual(call.extra, { ceiling: { reason: 'c' }, attributes: { profile: 'p1' } });
    });

    it('resolves the delegating identity to a principal through the same factory', async () => {
      const owner: IdentityRef = { type: 'user', id: 'owner-1' };
      const agent: IdentityRef = { type: 'agent', id: 'agent-1' };
      const p = await boot([strategy('agent', { verify: () => ({ ok: true, identity: agent, method: 'token', delegation: { onBehalfOf: owner, mode: 'inherit' } }) })]);
      p.identities.add({ id: owner.id, login: 'owner' });
      const principal = await p.service.principalOf(success(await p.service.authenticate(bearer('x'), ctx({ purpose: 'request' }))));
      assert.strictEqual(principal.type, 'agent');
      assert.strictEqual(principal.onBehalfOf?.id, owner.id);
      assert.strictEqual(principal.delegation, 'inherit');
      assert.deepStrictEqual(
        p.principals.calls.map((c) => c.id),
        [owner, agent],
      );
    });

    it('reads the facts from the session, and refuses a session that is gone', async () => {
      const p = await boot(undefined);
      await seedAlice(p);
      const now = new Date('2026-10-03T10:00:00Z');
      const r = success(await p.service.authenticate(pw(ALICE.login, ALICE.password), ctx({ now })));
      const principal = await p.service.principalOf(r);
      assert.strictEqual(principal.authn!.authenticatedAt.getTime(), now.getTime());
      assert.strictEqual(principal.authn!.sessionHandle, r.facts.sessionHandle);
      await p.sessions.revoke(r.session!);
      await assert.rejects(p.service.principalOf(r));
    });
  });

  describe('boot', () => {
    const failing = () => strategy('f', { verify: () => ({ ok: false, reason: 'invalid_credentials' }) });

    it('uses the throttle named by authn.throttle.service', async () => {
      const other = new MemoryAuthnThrottle(DEFAULT_THROTTLE_PARAMS);
      const p = await boot([failing()], { raw: { authn: { throttle: { service: 'OtherThrottle' } } }, register: (c) => bind(c, AuthnThrottle, 'OtherThrottle', other) });
      let called = 0;
      const attempt = other.attempt.bind(other);
      other.attempt = async (...a) => {
        called++;
        return attempt(...a);
      };
      await p.service.authenticate(bearer('x'), ctx());
      assert.strictEqual(called, 1);
      assert.strictEqual(throttle!.attempts.length, 0);
    });

    it('fails boot when authn.throttle.service names a throttle that is not registered', async () => {
      const message = await bootFails([failing()], { raw: { authn: { throttle: { service: 'DbAuthnThrottle' } } } }, 'authn.throttle.service', 'DbAuthnThrottle', 'MemoryAuthnThrottle');
      assert.ok(!message.includes('undefined'));
    });

    it('fails boot on a registered throttle or MFA policy factory that returns nothing, naming it as no throttle or policy', async () => {
      const voidThrottle = { raw: { authn: { throttle: { service: 'VoidThrottle' } } }, register: (c: IContainer) => bind(c, AuthnThrottle, 'VoidThrottle', undefined) };
      await bootFails([failing()], voidThrottle, 'authn.throttle.service "VoidThrottle" is not an AuthnThrottle');
      const interactive = strategy('i', { kinds: ['password'], interactive: true, verify: () => ({ ok: false, reason: 'invalid_credentials' }) });
      const voidPolicy = { raw: { authn: { mfa: { policy: { service: 'VoidPolicy' } } } }, register: (c: IContainer) => bind(c, MfaPolicy, 'VoidPolicy', undefined) };
      await bootFails([interactive], voidPolicy, 'authn.mfa.policy.service "VoidPolicy" is not an MfaPolicy');
    });

    it('takes the only throttle besides MemoryAuthnThrottle when authn.throttle.service is unset (K6)', async () => {
      const other = new RecordingThrottle(DEFAULT_THROTTLE_PARAMS);
      const p = await boot([failing()], { register: (c) => bind(c, AuthnThrottle, 'OtherThrottle', other) });
      await p.service.authenticate(bearer('x'), ctx());
      assert.strictEqual(other.attempts.length, 1);
      assert.strictEqual(throttle!.attempts.length, 0);
    });

    it('fails boot when authn.throttle.service is unset and two throttles besides the memory one are registered', async () => {
      const register = (c: IContainer) => {
        bind(c, AuthnThrottle, 'OtherThrottle', new RecordingThrottle(DEFAULT_THROTTLE_PARAMS));
        bind(c, AuthnThrottle, 'ThirdThrottle', new RecordingThrottle(DEFAULT_THROTTLE_PARAMS));
      };
      await bootFails([failing()], { register }, 'authn.throttle.service', 'OtherThrottle', 'ThirdThrottle');
    });

    it('fails boot when a required neighbour is not registered', async () => {
      await bootFails([failing()], { omit: ['IdentityStore'] }, 'IdentityStore', 'is not registered at container');
      await bootFails([failing()], { omit: ['PrincipalFactory'] }, 'PrincipalFactory', 'is not registered at container');
    });

    it('needs a SessionIssuer, the MfaPolicy and the MFA steps at every boot', async () => {
      const interactive = () => strategy('i', { kinds: ['password'], interactive: true, verify: () => ({ ok: false, reason: 'invalid_credentials' }) });
      for (const listed of [failing, interactive]) {
        await bootFails([listed()], { omit: ['SessionIssuer'] }, 'SessionIssuer', 'is not registered at container');
        await bootFails([listed()], { raw: { authn: { mfa: { policy: { service: 'NoSuchPolicy' } } } } }, 'authn.mfa.policy.service', 'NoSuchPolicy', 'DefaultMfaPolicy');
        await bootFails([listed()], { raw: { authn: { mfa: { steps: [{ name: 'gone', service: 'NoSuchStep' }] } } } }, 'authn.mfa.steps', 'NoSuchStep');
      }
    });

    describe('the MFA policy resolves once, before the secrets check', () => {
      const forced = { raw: { authn: { mfa: { policy: { forceForRoles: ['admin'] } } } } };
      const interactive = () => strategy('i', { kinds: ['password'], interactive: true, verify: () => ({ ok: false, reason: 'invalid_credentials' }) });

      it('fails with the policy own message, never an encryptionKey one', async () => {
        const message = await bootFails([interactive()], forced, 'authn.mfa.policy.forceForRoles needs a RoleSource to read roles, and none is registered');
        assert.ok(!message.includes('encryptionKey'), message);
      });
    });

    it('uses the MfaPolicy named by authn.mfa.policy.service', async () => {
      class Always extends MfaPolicy {
        async steps(): Promise<ReadonlyMap<string, MfaStep>> {
          return new Map();
        }
        async required(): Promise<readonly string[]> {
          return ['fake'];
        }
      }
      const p = await boot(undefined, { raw: { authn: { mfa: { policy: { service: 'AlwaysPolicy' } } } }, register: (c) => bind(c, MfaPolicy, 'AlwaysPolicy', new Always()) });
      await seedAlice(p);
      assert.strictEqual((await p.service.authenticate(pw(ALICE.login, ALICE.password), ctx())).status, 'mfa_required');
    });
  });
});
