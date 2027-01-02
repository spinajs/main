import assert from 'node:assert/strict';
import 'mocha';
import { FakeStrategy } from '@spinajs/authn-testing';
import type { Configuration } from '@spinajs/configuration';
import type { IContainer } from '@spinajs/di';

import { MemoryAuthnThrottle } from '../../src/index.js';
import type { AuthenticationResult, AuthnContext, Credentials, StrategyOutcome, ThrottleFlow, ThrottleKey } from '../../src/index.js';
import { buildCore, pinConfiguration, useHarnessLog } from '../behaviour/harness.js';
import type { CoreOptions, CoreParts } from '../behaviour/harness.js';

const IP6_A = '2001:db8::1';
const IP6_B = '2001:db8::ffff';
const IP6_OTHER_56 = '2001:db8:0:ff::1';

class RecordingThrottle extends MemoryAuthnThrottle {
  readonly attempts: { keys: ThrottleKey[]; flow: ThrottleFlow }[] = [];

  async attempt(keys: readonly ThrottleKey[], flow: ThrottleFlow, ctx: AuthnContext) {
    this.attempts.push({ keys: [...keys], flow });
    return super.attempt(keys, flow, ctx);
  }
}

const ctxAt = (ip: string | undefined, purpose: AuthnContext['purpose'] = 'login'): AuthnContext => ({ now: new Date(), ip, purpose });
const keyId = (k: ThrottleKey): string => `${k.kind}=${k.value}`;
const bearer = (token: string): Credentials => ({ kind: 'bearer', token });
const refuse = (): StrategyOutcome => ({ ok: false, reason: 'invalid_credentials' });

describe('DefaultAuthnService throttle keys on IPv6', function () {
  this.timeout(30000);

  useHarnessLog();

  let parts: CoreParts | undefined;
  let throttle: RecordingThrottle | undefined;

  afterEach(async () => {
    await parts?.dispose();
    parts = undefined;
    throttle = undefined;
  });

  async function boot(interactive: boolean, config = {}, account = 'acct-1', raw?: Record<string, unknown>): Promise<CoreParts> {
    const s = new FakeStrategy({ name: 'probe', kinds: ['bearer'], interactive, keys: () => [{ kind: 'account', value: account }], verify: refuse });
    const opts: CoreOptions = {
      throttle: (_c: Configuration, k: IContainer) => (throttle = pinConfiguration(new RecordingThrottle(), k)),
      strategies: [{ name: s.name, service: 'Svc_probe', instance: s, listed: true }],
      raw,
    };
    parts = await buildCore(config, opts);
    return parts;
  }

  const sent = (i: number): string[] => throttle!.attempts[i].keys.map(keyId);

  it('gives two addresses of one /64 the same ip and account-ip keys', async () => {
    const p = await boot(true);
    await p.service.authenticate(bearer('x'), ctxAt(IP6_A));
    await p.service.authenticate(bearer('x'), ctxAt(IP6_B));
    assert.deepStrictEqual(sent(0), ['account=login:acct-1', 'account-ip=login:acct-1|2001:db8::/64', 'ip=2001:db8::/64']);
    assert.deepStrictEqual(sent(1), sent(0));
  });

  it("gives a per-request strategy's account key the prefix too", async () => {
    const p = await boot(false);
    await p.service.authenticate(bearer('x'), ctxAt(IP6_A, 'request'));
    await p.service.authenticate(bearer('x'), ctxAt(IP6_B, 'request'));
    assert.deepStrictEqual(sent(0), ['account=request:acct-1|2001:db8::/64', 'account-ip=request:acct-1|2001:db8::/64', 'ip=2001:db8::/64']);
    assert.deepStrictEqual(sent(1), sent(0));
  });

  it('keeps another /64 on other keys', async () => {
    const p = await boot(true);
    await p.service.authenticate(bearer('x'), ctxAt(IP6_A));
    await p.service.authenticate(bearer('x'), ctxAt('2001:db8:0:1::1'));
    assert.notDeepStrictEqual(sent(1), sent(0));
    assert.ok(sent(1).includes('ip=2001:db8:0:1::/64'));
  });

  it('follows authn.throttle.ipv6Prefix', async () => {
    const p = await boot(true, { authn: { throttle: { ipv6Prefix: 56 } } });
    await p.service.authenticate(bearer('x'), ctxAt(IP6_A));
    await p.service.authenticate(bearer('x'), ctxAt(IP6_OTHER_56));
    assert.deepStrictEqual(sent(0), ['account=login:acct-1', 'account-ip=login:acct-1|2001:db8::/56', 'ip=2001:db8::/56']);
    assert.deepStrictEqual(sent(1), sent(0));
  });

  it('falls back to http.throttle.ipv6Prefix, the prefix @RateLimit and http.throttle count', async () => {
    const p = await boot(true, {}, 'acct-1', { http: { throttle: { ipv6Prefix: 56 } } });
    await p.service.authenticate(bearer('x'), ctxAt(IP6_A));
    await p.service.authenticate(bearer('x'), ctxAt(IP6_OTHER_56));
    assert.deepStrictEqual(sent(0), ['account=login:acct-1', 'account-ip=login:acct-1|2001:db8::/56', 'ip=2001:db8::/56']);
    assert.deepStrictEqual(sent(1), sent(0));
  });

  it('takes authn.throttle.ipv6Prefix over http.throttle.ipv6Prefix', async () => {
    const p = await boot(true, { authn: { throttle: { ipv6Prefix: 64 } } }, 'acct-1', { http: { throttle: { ipv6Prefix: 56 } } });
    await p.service.authenticate(bearer('x'), ctxAt(IP6_OTHER_56));
    assert.ok(sent(0).includes('ip=2001:db8:0:ff::/64'));
  });

  it('leaves IPv4 and IPv4-mapped addresses whole', async () => {
    const p = await boot(true);
    await p.service.authenticate(bearer('x'), ctxAt('192.0.2.10'));
    await p.service.authenticate(bearer('x'), ctxAt('::ffff:192.0.2.10'));
    assert.deepStrictEqual(sent(0), ['account=login:acct-1', 'account-ip=login:acct-1|192.0.2.10', 'ip=192.0.2.10']);
    assert.deepStrictEqual(sent(1), ['account=login:acct-1', 'account-ip=login:acct-1|::ffff:192.0.2.10', 'ip=::ffff:192.0.2.10']);
  });

  it('keeps the request without an address as before', async () => {
    const p = await boot(false);
    await p.service.authenticate(bearer('x'), ctxAt(undefined, 'request'));
    assert.deepStrictEqual(sent(0), ['account=request:acct-1|']);
  });

  it('backs off a /64 as one client on the ip key', async () => {
    const config = { authn: { throttle: { login: { ip: { free: 2, baseDelayMs: 1000, maxDelayMs: 1000 } } } } };
    const p = await boot(true, config);
    const results: AuthenticationResult[] = [];
    for (const ip of [IP6_A, IP6_B, '2001:db8::5']) results.push(await p.service.authenticate(bearer('x'), ctxAt(ip)));
    assert.strictEqual(results[1].status, 'failure');
    assert.deepStrictEqual({ ...results[2] }, { status: 'failure', reason: 'throttled', retryAfterSeconds: 1 });
  });

  it('keeps the full address in the audit events', async () => {
    const p = await boot(true);
    await p.service.authenticate(bearer('x'), ctxAt(IP6_A));
    const ips = p.events.all().map((e) => e.ip);
    assert.ok(ips.length > 0, 'an event is published');
    for (const ip of ips) assert.strictEqual(ip, IP6_A);
  });
});
