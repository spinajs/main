import 'mocha';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { KeyRegistry } from '@spinajs/authn/contracts';
import type { Credentials, KeyAlgorithm } from '@spinajs/authn/contracts';
import { generateKeyPair, runStrategyConformance } from '@spinajs/authn-testing';
import type { FakeClock, KitKeyPair } from '@spinajs/authn-testing';
import { keysApp } from './support/keys-app.js';
import { JwsAssertionStrategy } from '../src/strategies/index.js';
import { createTestApp, disposeTestApps } from '@spinajs/testing';
import { Log } from '@spinajs/log';
import { MemoryKeyStore } from '../src/registry/index.js';
import { KIT_AUDIENCE, SVC, keysWorld, serviceClient } from './harness.js';
import { SILENT } from './db.js';
import type { LogRecorder } from './support/log-recorder.js';
import './support/log-recorder.js';

async function world(clock?: FakeClock) {
  const w = await keysWorld({ clock });
  return { ...w, strategy: w.p.strategies[0] };
}

describe('JwsAssertionStrategy', () => {
  afterEach(disposeTestApps);

  it('accepts an assertion of a registered key: identity = owner, method jws, ceiling = scope', async () => {
    const w = await world();
    const { kp, kid } = await w.add(generateKeyPair('ES256'), { scope: { roles: ['runner'] } });
    assert.deepStrictEqual(await w.strategy.verify(w.assertion(kp, kid), w.ctx()), { ok: true, identity: SVC, method: 'jws', ceiling: { roles: ['runner'] } });
  });

  it('refuses a wrong iss form, audience, typ or jti, and a lifetime over the configured one', async () => {
    const w = await world();
    const { kp, kid } = await w.add();
    const refused = [w.assertion(kp, kid, { iss: SVC.id }), w.assertion(kp, kid, { iss: 'user:runner-1' }), w.assertion(kp, kid, { aud: 'other' }), w.assertion(kp, kid, {}, { typ: 'JWT' }), w.assertion(kp, kid, { jti: undefined }), w.assertion(kp, kid, { jti: '' }), w.assertion(kp, kid, { jti: 'j'.repeat(129) }), w.assertion(kp, kid, { jti: 7 }), w.assertion(kp, kid, { exp: w.nowS() + 301 }), { kind: 'jws-assertion', jws: 42 } as unknown as Credentials];
    for (const c of refused) {
      assert.deepStrictEqual(await w.strategy.verify(c, w.ctx()), { ok: false, reason: 'invalid_credentials' }, JSON.stringify(c));
    }
    assert.ok((await w.strategy.verify(w.assertion(kp, kid, { jti: 'j'.repeat(128), exp: w.nowS() + 300 }), w.ctx())).ok);
  });

  it('honours a lower configured lifetime', async () => {
    const w = await keysWorld({ config: { authn: { keys: { assertion: { maxLifetimeSeconds: 60, skewSeconds: 30 } } } } });
    const { kp, kid } = await w.add();
    const lasting = (seconds: number) => w.p.strategies[0].verify(w.assertion(kp, kid, { exp: w.nowS() + seconds }), w.ctx());
    assert.ok((await lasting(60)).ok);
    assert.strictEqual((await lasting(61)).ok, false);
  });

  it('gives revoked and expired as audit reasons, and the same answer for an unknown kid as for a bad signature', async () => {
    const w = await world();
    const a = await w.add();
    const b = await w.add(generateKeyPair('EdDSA'), { expiresAt: new Date(w.clock.now().getTime() + 1000) });
    await w.p.registry.revoke(SVC, a.kid, w.ctx());
    assert.deepStrictEqual(await w.strategy.verify(w.assertion(a.kp, a.kid), w.ctx()), { ok: false, reason: 'revoked' });
    w.clock.advance(1000);
    assert.deepStrictEqual(await w.strategy.verify(w.assertion(b.kp, b.kid), w.ctx()), { ok: false, reason: 'expired' });
    const c = await w.add();
    assert.deepStrictEqual(await w.strategy.verify(w.assertion(generateKeyPair('EdDSA'), c.kid), w.ctx()), { ok: false, reason: 'invalid_credentials' });
    assert.deepStrictEqual(await w.strategy.verify(w.assertion(c.kp, 'kit-unknown'), w.ctx()), { ok: false, reason: 'invalid_credentials' });
  });

  it('accepts a jti once per key within its lifetime', async () => {
    const w = await world();
    const a = await w.add();
    const b = await w.add();
    const jti = randomUUID();
    assert.ok((await w.strategy.verify(w.assertion(a.kp, a.kid, { jti }), w.ctx())).ok);
    assert.strictEqual((await w.strategy.verify(w.assertion(a.kp, a.kid, { jti }), w.ctx())).ok, false, 'the same jti again, newly signed');
    assert.ok((await w.strategy.verify(w.assertion(b.kp, b.kid, { jti }), w.ctx())).ok, 'jti is scoped to the key');
  });

  it('acceptedAt: judges iat and exp at that moment and claims no jti, but reads the key at now', async () => {
    const w = await world();
    const a = await w.add();
    const b = await w.add(generateKeyPair('EdDSA'), { expiresAt: new Date(w.clock.now().getTime() + 200_000) });
    const [c, d] = [w.assertion(a.kp, a.kid), w.assertion(b.kp, b.kid)];
    const acceptedAt = w.clock.now();
    assert.ok((await w.strategy.verify(c, w.ctx())).ok);
    assert.ok((await w.strategy.verify(d, w.ctx())).ok);

    w.clock.advance(150_000);
    assert.strictEqual((await w.strategy.verify(c, w.ctx())).ok, false, 'past exp + skew');
    for (let i = 0; i < 2; i++) assert.ok((await w.strategy.verify(c, w.ctx({ acceptedAt }))).ok, 'checked again');
    assert.strictEqual((await w.strategy.verify(c, w.ctx({ acceptedAt: new Date(acceptedAt.getTime() + 90_000) }))).ok, false, 'expired at acceptedAt');

    w.clock.advance(50_000);
    assert.deepStrictEqual(await w.strategy.verify(d, w.ctx({ acceptedAt })), { ok: false, reason: 'expired' });
    await w.p.registry.revoke(SVC, a.kid, w.ctx());
    assert.deepStrictEqual(await w.strategy.verify(c, w.ctx({ acceptedAt })), { ok: false, reason: 'revoked' });
  });

  it('throttles by kid, never by the token, and refuses the wrong kind', async () => {
    const w = await world();
    const { kp, kid } = await w.add();
    const c = w.assertion(kp, kid);
    assert.deepStrictEqual(w.strategy.throttleKeys(c, w.ctx({ ip: '192.0.2.1' })), [
      { kind: 'account', value: `key:${kid}` },
      { kind: 'account-ip', value: `key:${kid}|192.0.2.1` },
    ]);
    assert.deepStrictEqual(
      w.strategy.throttleKeys({ kind: 'jws-assertion', jws: 'garbage' }, w.ctx({ ip: '192.0.2.1' })).map((k) => k.value),
      ['key:?', 'key:?|192.0.2.1'],
    );
    assert.deepStrictEqual(await w.strategy.verify({ kind: 'bearer', token: 'x' }, w.ctx()), { ok: false, reason: 'unsupported_credentials' });
  });

  it('stamps last use at most once a minute, and again when the clock went back', async () => {
    const w = await world();
    const { kp, kid } = await w.add();
    await w.strategy.verify(w.assertion(kp, kid), w.ctx());
    const first = (await w.p.registry.byId(kid))!.lastUsedAt!.getTime();
    w.clock.advance(59_000);
    await w.strategy.verify(w.assertion(kp, kid), w.ctx());
    assert.strictEqual((await w.p.registry.byId(kid))!.lastUsedAt!.getTime(), first);
    w.clock.advance(1_000);
    await w.strategy.verify(w.assertion(kp, kid), w.ctx());
    assert.strictEqual((await w.p.registry.byId(kid))!.lastUsedAt!.getTime(), first + 60_000);
    await w.strategy.verify(w.assertion(kp, kid), w.ctx({ now: new Date(first + 50_000) }));
    assert.strictEqual((await w.p.registry.byId(kid))!.lastUsedAt!.getTime(), first + 50_000);
  });

  it('verifies through a registry that cannot stamp', async () => {
    const { registry, store, nonces } = (await world()).p;
    const { add, assertion, ctx } = serviceClient(registry);
    const { kp, kid } = await add();
    const readOnly = { byId: (id: string) => registry.byId(id) } as KeyRegistry;
    const app = await keysApp({ keys: { assertion: { audience: KIT_AUDIENCE } } }, { store, nonces, register: (container) => container.register(() => readOnly).as(KeyRegistry) });
    assert.ok((await (await app.resolve(JwsAssertionStrategy)).verify(assertion(kp, kid), ctx())).ok);
    assert.strictEqual((await registry.byId(kid))?.lastUsedAt, undefined);
  });

  it('a failed stamp is logged and never fails the verification', async () => {
    class UnwritableStore extends MemoryKeyStore {
      touch(): Promise<void> {
        return Promise.reject(new Error('db down'));
      }
    }
    // Loggers belong to the root container, and without a configuration there they take no targets.
    await createTestApp({ config: { logger: SILENT } });
    const app = await keysApp({ keys: { assertion: { audience: KIT_AUDIENCE } } }, { store: new UnwritableStore() });
    const { add, assertion, ctx } = serviceClient(app.registry);
    const { kp, kid } = await add();
    const log = app.container.resolve(Log, ['authn-keys']);
    const recorder = log.addTarget({ name: 'Stamps', type: 'KeysLogRecorder' }, { level: 'error' }) as LogRecorder;
    assert.deepStrictEqual(await (await app.resolve(JwsAssertionStrategy)).verify(assertion(kp, kid), ctx()), { ok: true, identity: SVC, method: 'jws' });
    await log.removeTarget('Stamps');
    assert.deepStrictEqual(
      recorder.entries.map(({ Variables }) => Variables.kid),
      [kid],
    );
  });

  it('keeps a jti until exp plus the skew: a replay just before then fails', async () => {
    const w = await world();
    w.clock.install();
    try {
      const { kp, kid } = await w.add();
      const c = w.assertion(kp, kid);
      const exp = w.nowS() + 60;
      w.clock.advance((60 + 29) * 1000);
      assert.strictEqual(Math.floor(w.clock.now().getTime() / 1000), exp + 29);
      assert.ok((await w.strategy.verify(c, w.ctx())).ok, 'still inside the skew');
      assert.strictEqual((await w.strategy.verify(c, w.ctx())).ok, false, 'the replay one second later in the same window');
    } finally {
      w.clock.uninstall();
    }
  });

  it('does the signature work for unknown, revoked and expired keys, and only for them', async () => {
    const w = await world();
    let work = 0;
    class Counting extends JwsAssertionStrategy {
      protected unknownKeyWork(alg: KeyAlgorithm, data: Uint8Array, signature: Uint8Array): void {
        work += 1;
        super.unknownKeyWork(alg, data, signature);
      }
    }
    const strategy = await w.p.container.resolve(Counting);
    const verify = (kp: KitKeyPair, kid: string) => strategy.verify(w.assertion(kp, kid), w.ctx());
    const known = await w.add();
    await verify(generateKeyPair('EdDSA'), known.kid);
    assert.strictEqual(work, 0, 'a known key does the real verification');
    await verify(known.kp, 'kit-unknown');
    assert.strictEqual(work, 1, 'unknown kid');
    const revoked = await w.add();
    await w.p.registry.revoke(SVC, revoked.kid, w.ctx());
    await verify(revoked.kp, revoked.kid);
    assert.strictEqual(work, 2, 'revoked key');
    const expired = await w.add(generateKeyPair('EdDSA'), { expiresAt: new Date(w.clock.now().getTime() + 1000) });
    w.clock.advance(1000);
    await verify(expired.kp, expired.kid);
    assert.strictEqual(work, 3, 'expired key');
  });

  it('refuses a token over 8 KiB before parsing it', async () => {
    const w = await world();
    const { kp, kid } = await w.add();
    const big = w.assertion(kp, kid, { pad: 'x'.repeat(9000) });
    assert.deepStrictEqual(await w.strategy.verify(big, w.ctx()), { ok: false, reason: 'invalid_credentials' });
    assert.deepStrictEqual(w.strategy.throttleKeys(big, w.ctx()).map((k) => k.value)[0], 'key:?');
  });

  it('cannot be built without an audience', async () => {
    const app = await keysApp();
    await assert.rejects(app.resolve(JwsAssertionStrategy), /audience/);
  });
});

runStrategyConformance(
  async ({ clock }) => {
    const w = await world(clock);
    const { kp, kid } = await w.add();
    const other = generateKeyPair('EdDSA');
    w.p.events.clear();
    return {
      strategy: w.strategy,
      valid: async () => w.assertion(kp, kid),
      invalid: async () => w.assertion(other, kid),
      unknown: async () => w.assertion(other, other.kid),
      sameId: async () => w.assertion(kp, kid),
      secretsOf: (c) => [String((c as { jws?: unknown }).jws)],
      sessions: { count: async () => (await w.p.sessionStorage.storedKeys()).length },
      events: w.p.events,
      dispose: w.p.dispose,
    };
  },
  { title: 'authn-keys: JwsAssertionStrategy conformance' },
);
