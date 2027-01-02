import 'mocha';
import assert from 'node:assert/strict';
import '@spinajs/authn';
import { AuthnService, IdentityStore, PrincipalFactory, SessionIssuer } from '@spinajs/authn/contracts';
import type { AuthenticationResult, AuthnContext, Credentials } from '@spinajs/authn/contracts';
import { FakeIdentityStore, MemorySessionIssuer, RecordingEventListener, RecordingPrincipalFactory, generateKeyPair, throttleParams } from '@spinajs/authn-testing';
import type { ConfigOverrides, KitKeyPair } from '@spinajs/authn-testing';
import { disposeTestApps } from '@spinajs/testing';
import { KIT_AUDIENCE, serviceClient } from './harness.js';
import { keysApp } from './support/keys-app.js';

// K5: the real DefaultAuthnService over the real per-request key strategies and MemoryAuthnThrottle.

const IP = '192.0.2.10';

async function world(config: ConfigOverrides = {}) {
  const app = await keysApp(
    {
      keys: { assertion: { audience: KIT_AUDIENCE } },
      strategies: [
        { name: 'keys-jws', service: 'JwsAssertionStrategy' },
        { name: 'keys-httpsig', service: 'HttpSignatureStrategy' },
      ],
      throttle: { service: 'MemoryAuthnThrottle', ...throttleParams(config) },
    },
    {
      listeners: [new RecordingEventListener()],
      register: (container) => {
        container.register(() => new FakeIdentityStore()).as(IdentityStore);
        container.register(() => new RecordingPrincipalFactory()).as(PrincipalFactory);
        container.register(() => new MemorySessionIssuer()).as(SessionIssuer);
      },
    },
  );
  const service = await app.container.resolve(AuthnService);
  const client = serviceClient(app.registry);
  const signed = (kp: KitKeyPair, kid: string): Credentials => client.cred(client.signed(kp, kid));
  const auth = (c: Credentials, over: Partial<AuthnContext> = {}) => service.authenticate(c, client.ctx({ ip: IP, ...over }));
  return { ...client, signed, auth };
}

const statuses = (rs: readonly AuthenticationResult[]): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const r of rs) {
    const k = r.status === 'failure' ? `failure:${r.reason}` : r.status;
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
};

describe('authn-keys per-request throttling (K5, K6, DefaultAuthnService)', function () {
  this.timeout(30_000);

  afterEach(disposeTestApps);

  it('lets 30 parallel valid assertions and 30 parallel valid signed requests of one key through', async () => {
    const w = await world();
    const { kp, kid } = await w.add();
    const assertions = await Promise.all(Array.from({ length: 30 }, () => w.auth(w.assertion(kp, kid))));
    assert.deepStrictEqual(statuses(assertions), { success: 30 });
    const requests = await Promise.all(Array.from({ length: 30 }, () => w.auth(w.signed(kp, kid))));
    assert.deepStrictEqual(statuses(requests), { success: 30 });
  });

  it('throttles repeated bad signatures on a kid with backoff, the owner included, until the delay ends', async () => {
    const w = await world();
    const { kp, kid } = await w.add();
    const forged = generateKeyPair('EdDSA');
    const free = throttleParams().login.account!.free;
    for (let i = 0; i < free; i++) assert.deepStrictEqual(await w.auth(w.assertion(forged, kid)), { status: 'failure', reason: 'invalid_credentials' }, `bad ${i + 1}`);
    assert.deepStrictEqual(await w.auth(w.assertion(forged, kid)), { status: 'failure', reason: 'throttled', retryAfterSeconds: 1 });
    assert.deepStrictEqual(await w.auth(w.signed(kp, kid)), { status: 'failure', reason: 'throttled', retryAfterSeconds: 1 });
    w.clock.tick(1000);
    assert.strictEqual((await w.auth(w.signed(kp, kid))).status, 'success', 'the owner after the delay');
    assert.strictEqual((await w.auth(w.assertion(forged, kid))).status, 'failure');
  });

  it('K6: a forger who knows a kid cannot hold its owner in backoff from another ip, and backs off itself', async () => {
    const w = await world();
    const { kp, kid } = await w.add();
    const forged = generateKeyPair('EdDSA');
    const elsewhere = { ip: '198.51.100.7' };
    const free = throttleParams().login.account!.free;
    for (let i = 0; i < free; i++) assert.deepStrictEqual(await w.auth(w.assertion(forged, kid), elsewhere), { status: 'failure', reason: 'invalid_credentials' }, `forged ${i + 1}`);
    assert.deepStrictEqual(await w.auth(w.signed(forged, kid), elsewhere), { status: 'failure', reason: 'throttled', retryAfterSeconds: 1 });
    assert.strictEqual((await w.auth(w.assertion(kp, kid))).status, 'success', 'the owner from its own ip');
    assert.strictEqual((await w.auth(w.signed(kp, kid))).status, 'success');
    assert.deepStrictEqual(await w.auth(w.assertion(forged, kid), elsewhere), { status: 'failure', reason: 'throttled', retryAfterSeconds: 1 }, 'the forger still waits');
  });

  it('keeps the failures of unknown kids on the ip key while valid requests from that ip succeed', async () => {
    const w = await world({ authn: { throttle: { login: { ip: { free: 3, baseDelayMs: 1000, maxDelayMs: 300000 } } } } });
    const { kp, kid } = await w.add();
    const stranger = generateKeyPair('EdDSA');
    for (let i = 0; i < 3; i++) {
      assert.strictEqual((await w.auth(w.assertion(stranger, `kit-unknown-${i}`))).status, 'failure', `unknown kid ${i + 1}`);
      if (i < 2) assert.strictEqual((await w.auth(w.assertion(kp, kid))).status, 'success', `own key ${i + 1}`);
    }
    assert.deepStrictEqual(await w.auth(w.assertion(stranger, 'kit-unknown-3')), { status: 'failure', reason: 'throttled', retryAfterSeconds: 1 });
    assert.deepStrictEqual(await w.auth(w.assertion(kp, kid)), { status: 'failure', reason: 'throttled', retryAfterSeconds: 1 });
  });
});
