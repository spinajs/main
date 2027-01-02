import assert from 'node:assert/strict';
import 'mocha';
import { ALICE, IP_A, NOBODY, WRONG, pw } from '@spinajs/authn-testing';
import type { ConfigOverrides, FakeStrategy } from '@spinajs/authn-testing';
import { LogLevel } from '@spinajs/log-common';
import sinon from 'sinon';

import { DEFAULT_THROTTLE_PARAMS, MemoryAuthnThrottle } from '../../src/index.js';
import type { AuthenticationResult, AuthnContext, Credentials, IdentityRef, StrategyOutcome } from '../../src/index.js';
import { pinConfiguration } from '../behaviour/harness.js';
import type { CoreOptions } from '../behaviour/harness.js';
import { bearer, callKeys, ctx, failure, listed, login, seed, strategy, success, tokenOf, useCoreApp, verifyCalls } from '../support/core-app.js';
import type { CoreApp } from '../support/core-app.js';
import { useRecordedLog } from '../support/recorded-log.js';

const OWNER: IdentityRef = { type: 'user', id: 'owner-1' };
const OTHER_IP = '198.51.100.7';
const T0 = Date.parse('2026-10-04T10:00:00Z');
const at = (ms: number, over: Partial<AuthnContext> = {}): AuthnContext => ctx({ now: new Date(T0 + ms), purpose: 'request', ...over });
const backoff = (free: number, baseDelayMs: number, maxDelayMs = baseDelayMs) => ({ free, baseDelayMs, maxDelayMs });
const limits = (login: Record<string, unknown>): ConfigOverrides => ({ authn: { throttle: { login } } });
const refuse = (): StrategyOutcome => ({ ok: false, reason: 'invalid_credentials' });

const succeeded = (all: readonly AuthenticationResult[]): number => all.filter((r) => r.status === 'success').length;
const failed = (all: readonly AuthenticationResult[], reason: string): number => all.filter((r) => r.status === 'failure' && r.reason === reason).length;

/** The seconds one more attempt from `IP_A` would have to wait. */
async function ipDelay(p: CoreApp, now: Date): Promise<number> {
  const verdict = await (p.throttle as MemoryAuthnThrottle).peek([{ kind: 'ip', value: IP_A }], 'login', ctx({ now }));
  return verdict.allowed ? 0 : verdict.retryAfterSeconds;
}

describe('DefaultAuthnService: what a login counts in the throttle', function () {
  this.timeout(30000);

  const boot = useCoreApp();
  const logged = useRecordedLog();

  /** `<kid>:<secret>`, keyed by the kid as authn-keys keys its strategies; `<kid>:good` verifies. */
  const keyLike = (interactive = false) =>
    strategy('keys', {
      interactive,
      keys: (c) => [{ kind: 'account', value: `key:${tokenOf(c).split(':')[0]}` }],
      verify: (c) => (tokenOf(c).endsWith(':good') ? { ok: true, identity: OWNER, method: 'jws' } : refuse()),
    });

  async function bootKeys(config: ConfigOverrides = {}, strategies: FakeStrategy[] = [keyLike()], opts: CoreOptions = {}): Promise<CoreApp> {
    const p = await boot({ strategies: listed(...strategies), ...opts }, config);
    p.identities.add({ id: OWNER.id, login: 'owner@example.test' });
    return p;
  }

  it('refuses before verify, audits throttle.block, and answers alike for known and unknown logins', async () => {
    const p = await boot({}, limits({ account: backoff(1, 2000) }));
    await seed(p);
    for (const name of [ALICE.login, NOBODY]) {
      failure(await p.service.authenticate(pw(name, WRONG), ctx()), 'invalid_credentials');
      const before = verifyCalls(p);
      const r = failure(await p.service.authenticate(pw(name, WRONG), ctx()), 'throttled');
      assert.strictEqual(r.retryAfterSeconds, 2, name);
      assert.strictEqual(verifyCalls(p), before, 'nothing verified');
    }
    assert.strictEqual(p.events.ofType('throttle.block').length, 2);
  });

  it('calls succeed only after a success', async () => {
    const p = await boot();
    await seed(p);
    failure(await p.service.authenticate(pw(ALICE.login, WRONG), ctx()), 'invalid_credentials');
    assert.strictEqual(p.succeeds.callCount, 0);
    success(await login(p));
    assert.strictEqual(p.succeeds.callCount, 1);
    assert.deepStrictEqual(callKeys(p.succeeds, 'login'), [callKeys(p.attempts, 'login')[1]]);
  });

  it('adds an account-ip key next to each account key a strategy gives without one', async () => {
    const p = await boot({ strategies: listed(strategy('acct', { interactive: true, keys: () => [{ kind: 'account', value: 'acct-1' }], verify: refuse })) });
    await p.service.authenticate(bearer('x'), ctx());
    await p.service.authenticate(bearer('x'), ctx({ ip: undefined }));
    assert.deepStrictEqual(callKeys(p.attempts), [['account=login:acct-1', `account-ip=login:acct-1|${IP_A}`, `ip=${IP_A}`], ['account=login:acct-1']]);
  });

  it('adds the global key as soon as authn.throttle.global is set, and not before', async () => {
    const p = await boot({ strategies: listed(strategy('g', { verify: refuse })) });
    await p.service.authenticate(bearer('x'), ctx());
    p.configuration.set('authn.throttle.global', backoff(100, 1));
    await p.service.authenticate(bearer('x'), ctx());
    assert.deepStrictEqual(
      callKeys(p.attempts).map((keys) => keys.some((k) => k.startsWith('global='))),
      [false, true],
    );
  });

  describe('the order of the calls', () => {
    async function spied(s: FakeStrategy) {
      const p = await bootKeys({}, [s]);
      return { p, peek: sinon.spy(p.throttle as MemoryAuthnThrottle, 'peek'), verify: sinon.spy(s, 'verify') };
    }

    it('a per-request success writes nothing while no failure of its keys is counted', async () => {
      const { p, peek, verify } = await spied(keyLike());
      success(await p.service.authenticate(bearer('a:good'), at(0)));
      sinon.assert.callOrder(peek, verify);
      assert.deepStrictEqual([peek.callCount, p.attempts.callCount, p.succeeds.callCount], [1, 0, 0]);
    });

    it('a per-request failure is counted after verify, and the next success gives it back once', async () => {
      const { p, peek, verify } = await spied(keyLike());
      failure(await p.service.authenticate(bearer('a:bad'), at(0)), 'invalid_credentials');
      sinon.assert.callOrder(peek, verify, p.attempts);
      success(await p.service.authenticate(bearer('a:good'), at(1)));
      assert.deepStrictEqual([peek.callCount, p.attempts.callCount, p.succeeds.callCount], [2, 1, 1]);
    });

    it('an interactive login is counted before verify and given back after it (A05)', async () => {
      const { p, peek, verify } = await spied(keyLike(true));
      success(await p.service.authenticate(bearer('a:good'), at(0, { purpose: 'login' })));
      sinon.assert.callOrder(p.attempts, verify, p.succeeds);
      assert.strictEqual(peek.callCount, 0);
    });
  });

  describe('per-request strategies count failures only (K5)', () => {
    it('lets parallel requests with one valid credential through, past the account and ip free counts', async () => {
      const p = await bootKeys();
      const n = DEFAULT_THROTTLE_PARAMS.login.ip!.free + 10;
      const all = await Promise.all(Array.from({ length: n }, () => p.service.authenticate(bearer('a:good'), at(0))));
      assert.strictEqual(succeeded(all), n);
      assert.strictEqual(verifyCalls(p), n);
      assert.strictEqual(p.attempts.callCount, 0, 'a success counts nothing');
    });

    it('lets parallel requests with many valid credentials from one ip through', async () => {
      const p = await bootKeys();
      const n = DEFAULT_THROTTLE_PARAMS.login.ip!.free + 5;
      const all = await Promise.all(Array.from({ length: n }, (_, i) => p.service.authenticate(bearer(`k${i}:good`), at(0))));
      assert.strictEqual(succeeded(all), n);
    });

    it('counts a failure after verify, backs off, and verifies nothing while the delay holds', async () => {
      const p = await bootKeys(limits({ account: backoff(2, 1000, 60000) }));
      failure(await p.service.authenticate(bearer('a:bad'), at(0)), 'invalid_credentials');
      failure(await p.service.authenticate(bearer('a:bad'), at(1)), 'invalid_credentials');
      const verified = verifyCalls(p);
      assert.strictEqual(failure(await p.service.authenticate(bearer('a:bad'), at(2)), 'throttled').retryAfterSeconds, 1);
      assert.strictEqual(failure(await p.service.authenticate(bearer('a:good'), at(3)), 'throttled').retryAfterSeconds, 1, 'the owner waits out the same delay');
      assert.strictEqual(verifyCalls(p), verified, 'nothing verified');
      failure(await p.service.authenticate(bearer('a:bad'), at(1001)), 'invalid_credentials');
      assert.strictEqual(failure(await p.service.authenticate(bearer('a:bad'), at(1002)), 'throttled').retryAfterSeconds, 2, 'the delay doubles');
      assert.strictEqual(p.events.ofType('throttle.block').length, 3);
    });

    it('answers throttled to the failures of a parallel burst beyond the free slots, and backs off after it', async () => {
      const p = await bootKeys(limits({ account: backoff(2, 1000, 60000) }));
      const all = await Promise.all(Array.from({ length: 10 }, () => p.service.authenticate(bearer('a:bad'), at(0))));
      assert.deepStrictEqual([failed(all, 'invalid_credentials'), failed(all, 'throttled')], [2, 8]);
      failure(await p.service.authenticate(bearer('a:good'), at(1)), 'throttled');
    });

    it('counts a verified credential that the identity status refuses', async () => {
      const p = await bootKeys(limits({ account: backoff(1, 1000) }));
      p.identities.setStatus(OWNER, { banned: true });
      failure(await p.service.authenticate(bearer('a:good'), at(0)), 'invalid_credentials');
      assert.strictEqual(p.attempts.callCount, 1);
      failure(await p.service.authenticate(bearer('a:good'), at(1)), 'throttled');
    });

    it('counts every kind of failure, not only invalid_credentials', async () => {
      const outcomes: Record<string, () => StrategyOutcome> = {
        throws: () => {
          throw new RangeError('strategy down');
        },
        broken: () => ({}) as StrategyOutcome,
        revoked: () => ({ ok: false, reason: 'revoked' }),
        expired: () => ({ ok: false, reason: 'expired' }),
        unsupported: () => ({ ok: false, reason: 'unsupported_credentials' }),
        unlinked: () => ({ ok: true, external: { provider: 'kit-p', subject: 'nobody' }, method: 'jwt' }),
        storefail: () => ({ ok: true, identity: OWNER, method: 'token' }),
      };
      const p = await boot({ strategies: listed(strategy('every', { keys: (c) => [{ kind: 'account', value: tokenOf(c) }], verify: (c) => outcomes[tokenOf(c)]() })) });
      sinon.stub(p.identities, 'status').rejects(new Error('store down'));
      for (const [i, name] of Object.keys(outcomes).entries()) {
        assert.strictEqual((await p.service.authenticate(bearer(name), at(i))).status, 'failure', name);
        assert.strictEqual(p.attempts.callCount, i + 1, `${name} is counted`);
        assert.ok(callKeys(p.attempts)[i].includes(`ip=${IP_A}`), `${name} counts on the address`);
      }
    });

    it("never clears other credentials' failures from the ip key on a success (H31)", async () => {
      const p = await bootKeys(limits({ ip: backoff(3, 1000, 300000) }));
      for (let i = 0; i < 3; i++) {
        failure(await p.service.authenticate(bearer(`victim${i}:guess`), at(i * 2)), 'invalid_credentials');
        if (i < 2) success(await p.service.authenticate(bearer('own:good'), at(i * 2 + 1)));
      }
      failure(await p.service.authenticate(bearer('victim3:guess'), at(10)), 'throttled');
      failure(await p.service.authenticate(bearer('own:good'), at(11)), 'throttled');
    });

    it("takes only the answering credential's own failures off the ip key (D8)", async () => {
      const p = await bootKeys(limits({ ip: backoff(1, 1000, 300000) }));
      const last = at(3000);
      failure(await p.service.authenticate(bearer('own:bad'), at(0)), 'invalid_credentials');
      failure(await p.service.authenticate(bearer('own:bad'), at(1000)), 'invalid_credentials');
      failure(await p.service.authenticate(bearer('victim:guess'), last), 'invalid_credentials');
      assert.strictEqual(await ipDelay(p, last.now), 4, 'the delay of three failures');
      success(await p.service.authenticate(bearer('own:good'), at(7000)));
      assert.strictEqual(await ipDelay(p, last.now), 1, 'the delay of one');
      assert.deepStrictEqual(callKeys(p.succeeds), [[`account=request:key:own|${IP_A}`, `account-ip=request:key:own|${IP_A}`, `ip=${IP_A}`]]);
    });

    it('counts before verify when an interactive strategy is among the candidates', async () => {
      const p = await bootKeys({}, [keyLike(), strategy('login', { interactive: true, verify: () => ({ ok: false, reason: 'unsupported_credentials' }) })]);
      const free = DEFAULT_THROTTLE_PARAMS.login.account!.free;
      const all = await Promise.all(Array.from({ length: free + 3 }, () => p.service.authenticate(bearer('a:good'), at(0))));
      assert.strictEqual(succeeded(all), free);
    });

    it('keeps counting interactive logins before verify', async () => {
      const p = await bootKeys({}, [keyLike(true)]);
      const free = DEFAULT_THROTTLE_PARAMS.login.account!.free;
      const all = await Promise.all(Array.from({ length: free + 3 }, () => p.service.authenticate(bearer('a:good'), at(0, { purpose: 'login' }))));
      assert.deepStrictEqual([succeeded(all), failed(all, 'throttled')], [free, 3]);
      assert.strictEqual(verifyCalls(p), free);
    });

    it('counts before verify, and warns at boot, when the throttle cannot peek', async () => {
      const p = await bootKeys({}, [keyLike()], { throttle: (_c, k) => Object.defineProperty(pinConfiguration(new MemoryAuthnThrottle(), k), 'peek', { value: undefined }) });
      const free = DEFAULT_THROTTLE_PARAMS.login.account!.free;
      const all = await Promise.all(Array.from({ length: free + 3 }, () => p.service.authenticate(bearer('a:good'), at(0))));
      assert.strictEqual(succeeded(all), free);
      assert.ok(logged('authn-boot').some((e) => e.Level === LogLevel.Warn && e.Variables.message.includes('the throttle has no peek()')));
    });
  });

  describe('backoff per credential and ip (K6)', () => {
    const ONE_FREE = limits({ account: backoff(1, 60000) });

    it("gives a per-request strategy's account key the ip, and keeps its account-ip bookkeeping", async () => {
      const p = await bootKeys();
      failure(await p.service.authenticate(bearer('a:bad'), at(0)), 'invalid_credentials');
      failure(await p.service.authenticate(bearer('a:bad'), at(1, { ip: undefined })), 'invalid_credentials');
      const [withIp, withoutIp] = callKeys(p.attempts);
      assert.deepStrictEqual(withIp, [`account=request:key:a|${IP_A}`, `account-ip=request:key:a|${IP_A}`, `ip=${IP_A}`]);
      assert.deepStrictEqual(withoutIp, ['account=request:key:a|'], 'requests without an ip share one key');
    });

    it("failures from another ip never delay the credential's owner, and still back the attacker off", async () => {
      const p = await bootKeys(ONE_FREE);
      failure(await p.service.authenticate(bearer('a:forged'), at(0, { ip: OTHER_IP })), 'invalid_credentials');
      for (let i = 1; i <= 5; i++) failure(await p.service.authenticate(bearer('a:forged'), at(i, { ip: OTHER_IP })), 'throttled');
      const verified = verifyCalls(p);
      success(await p.service.authenticate(bearer('a:good'), at(10)));
      success(await p.service.authenticate(bearer('a:good'), at(11)));
      assert.strictEqual(verifyCalls(p), verified + 2);
      assert.strictEqual(failure(await p.service.authenticate(bearer('a:forged'), at(12, { ip: OTHER_IP })), 'throttled').retryAfterSeconds, 60, "the owner's success does not free the attacker's key");
    });

    it('a guesser from one ip is throttled by the credential key, then by the ip key across credentials', async () => {
      const p = await bootKeys(limits({ account: backoff(2, 60000), ip: backoff(4, 60000) }));
      failure(await p.service.authenticate(bearer('v:g1'), at(0)), 'invalid_credentials');
      failure(await p.service.authenticate(bearer('v:g2'), at(1)), 'invalid_credentials');
      failure(await p.service.authenticate(bearer('v:g3'), at(2)), 'throttled');
      failure(await p.service.authenticate(bearer('w:g1'), at(3)), 'invalid_credentials');
      failure(await p.service.authenticate(bearer('x:g1'), at(4)), 'invalid_credentials');
      const verified = verifyCalls(p);
      failure(await p.service.authenticate(bearer('y:g1'), at(5)), 'throttled');
      assert.strictEqual(verifyCalls(p), verified, 'the ip key refuses before verify');
    });

    it('a login string cannot name a per-request key, whatever it spells', async () => {
      const local = strategy('local', { kinds: ['password'], interactive: true, keys: (c) => [{ kind: 'account', value: String((c as { login?: unknown }).login) }], verify: refuse });
      const p = await bootKeys(ONE_FREE, [keyLike(), local]);
      for (const spelled of [`key:a|${IP_A}`, `request:key:a|${IP_A}`, 'key:a', 'request:key:a']) {
        const tries = [];
        for (let i = 0; i < 3; i++) tries.push(await p.service.authenticate(pw(spelled, WRONG), at(i, { purpose: 'login', ip: OTHER_IP })));
        failure(tries[2], 'throttled');
      }
      success(await p.service.authenticate(bearer('a:good'), at(10)));
    });

    it('keeps a credential-wide account key for interactive strategies', async () => {
      const p = await bootKeys(ONE_FREE, [keyLike(true)]);
      failure(await p.service.authenticate(bearer('a:bad'), at(0, { purpose: 'login', ip: OTHER_IP })), 'invalid_credentials');
      assert.deepStrictEqual(callKeys(p.attempts), [['account=login:key:a', `account-ip=login:key:a|${OTHER_IP}`, `ip=${OTHER_IP}`]]);
      failure(await p.service.authenticate(bearer('a:good'), at(1, { purpose: 'login' })), 'throttled');
    });
  });

  describe('a success takes only its own account off the ip key (D8)', () => {
    /** Takes `mallory` with the password `right`; one that owns no login answers unsupported_credentials after giving its keys. */
    const passwordLike = (name: string, prefix: string, over: { accountIp?: (account: string) => string; owns?: boolean } = {}): FakeStrategy =>
      strategy(name, {
        kinds: ['password'],
        interactive: true,
        keys: (c) => {
          const account = prefix + String((c as { login?: unknown }).login);
          return [{ kind: 'account', value: account }, ...(over.accountIp ? [{ kind: 'account-ip', value: over.accountIp(account) }] : [])];
        },
        verify: (c: Credentials) => {
          if (over.owns === false) return { ok: false, reason: 'unsupported_credentials' };
          const { login: name_, password } = c as { login?: unknown; password?: unknown };
          return name_ === 'mallory' && password === 'right' ? { ok: true, identity: { type: 'user', id: 'mallory' }, method: 'password' } : refuse();
        },
      });

    async function bootMallory(...strategies: FakeStrategy[]) {
      const p = await boot({ strategies: listed(...strategies) });
      p.identities.add({ id: 'mallory', login: 'mallory' });
      let now = T0;
      /** Waits out each delay, as a patient client does. */
      const patiently = async (name: string, password: string, ip = IP_A): Promise<AuthenticationResult> => {
        for (;;) {
          const r = await p.service.authenticate(pw(name, password), ctx({ now: new Date(now), ip }));
          if (r.status !== 'failure' || r.reason !== 'throttled') {
            now += 1;
            return r;
          }
          now += r.retryAfterSeconds! * 1000;
        }
      };
      /** As many failures of other accounts as the ip has free: one failure less, and the ip waits no more. */
      const stuff = async (): Promise<void> => {
        for (let i = 0; i < DEFAULT_THROTTLE_PARAMS.login.ip!.free; i++) failure(await patiently(`victim${i}`, 'guess'), 'invalid_credentials');
        assert.strictEqual(await ipDelay(p, new Date(now)), 1);
      };
      return { p, patiently, stuff, delay: () => ipDelay(p, new Date(now)) };
    }

    for (const [label, strategies] of [
      ['one candidate', () => [passwordLike('local', '')]],
      ['two password candidates, the first answering', () => [passwordLike('local', ''), passwordLike('ldap', 'ldap:', { owns: false })]],
      ['a first candidate that gives keys and then answers unsupported_credentials', () => [passwordLike('ldap', 'ldap:', { owns: false }), passwordLike('local', '')]],
    ] as const) {
      it(`keeps the failures of the other accounts with ${label}`, async () => {
        const { patiently, stuff, delay } = await bootMallory(...strategies());
        await stuff();
        for (let i = 0; i < 5; i++) {
          success(await patiently('mallory', 'right'));
          assert.strictEqual(await delay(), 1, 'the delay of the failures alone');
        }
      });
    }

    it("builds account-ip itself and ignores the strategy's, so failures on another ip clear nothing here (D8b)", async () => {
      const { p, patiently, stuff, delay } = await bootMallory(passwordLike('local', '', { accountIp: (a) => `acct:${a}` }));
      await stuff();
      for (let i = 0; i < 5; i++) failure(await patiently('mallory', 'wrong', '203.0.113.9'), 'invalid_credentials');
      success(await patiently('mallory', 'right'));
      assert.strictEqual(await delay(), 1);
      assert.ok(callKeys(p.attempts)[0].includes(`account-ip=login:victim0|${IP_A}`));
      assert.ok(!callKeys(p.attempts).flat().some((k) => k.includes('acct:')));
    });

    it('counts the keys of every candidate, and passes those of the answering one to succeed', async () => {
      const { p, patiently } = await bootMallory(passwordLike('ldap', 'ldap:', { owns: false }), passwordLike('local', ''));
      success(await patiently('mallory', 'right'));
      assert.deepStrictEqual(callKeys(p.attempts), [['account=login:ldap:mallory', `account-ip=login:ldap:mallory|${IP_A}`, 'account=login:mallory', `account-ip=login:mallory|${IP_A}`, `ip=${IP_A}`]]);
      assert.deepStrictEqual(callKeys(p.succeeds), [['account=login:mallory', `account-ip=login:mallory|${IP_A}`, `ip=${IP_A}`]]);
    });
  });
});
