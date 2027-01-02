import 'mocha';
import assert from 'node:assert/strict';
import { AuthnAudit } from '@spinajs/authn/audit';
import { credentialTag, identityTag } from '@spinajs/authn/contracts';
import type { KeyOwner, KeyRecord } from '@spinajs/authn/contracts';
import { FakeBackoffThrottle, FakeClock, MemorySecretStore, RecordingEventListener, generateKeyPair, throttleParams } from '@spinajs/authn-testing';
import { FakeTransport, FakeWire, ProcessBus } from '@spinajs/message-bus/testing';

import type { KeyCacheOptions } from '../src/options/index.js';
import { DefaultKeyRegistry, MemoryKeyStore } from '../src/registry/index.js';
import { keysOptionsFor } from './support/keys-options.js';

const SECOND = 1000;
const AUD = 'https://keys.cache.test';
const SVC: KeyOwner & { type: 'service' } = { type: 'service', id: 'svc-cache' };
const OTHER: KeyOwner & { type: 'service' } = { type: 'service', id: 'svc-other' };
const ADMIN = { type: 'user', id: 'admin' };

/** A MemoryKeyStore that counts the reads `byId` reaches. */
class CountingKeyStore extends MemoryKeyStore {
  public gets = 0;

  async get(kid: string): Promise<KeyRecord | null> {
    this.gets++;
    return super.get(kid);
  }
}

describe('DefaultKeyRegistry key cache', () => {
  let clock: FakeClock;

  beforeEach(() => {
    clock = new FakeClock();
    clock.install();
  });

  afterEach(() => {
    clock.uninstall();
  });

  async function world(cache: KeyCacheOptions = { ttlSeconds: 10, maxEntries: 10_000 }) {
    const store = new CountingKeyStore();
    const bus = new ProcessBus(new FakeTransport(new FakeWire()));
    await bus.live();
    const registry = new DefaultKeyRegistry({
      store,
      secrets: new MemorySecretStore(),
      throttle: new FakeBackoffThrottle(throttleParams()),
      audit: AuthnAudit.over([new RecordingEventListener()]),
      options: keysOptionsFor({ assertion: { audience: AUD }, cache }),
      bus,
    });
    const register = async (owner: KeyOwner & { type: 'service' } = SVC): Promise<KeyRecord> => {
      const r = await registry.register({ owner, actor: ADMIN, jwk: generateKeyPair('EdDSA').publicJwk }, clock.ctx());
      assert.ok(r.ok, 'the key is registered');
      return r.key;
    };
    /** byId and the store reads it cost. */
    const byId = async (kid: string) => {
      const before = store.gets;
      const key = await registry.byId(kid);
      return { key, reads: store.gets - before };
    };
    return { store, bus, registry, register, byId };
  }

  it('two byId calls within the ttl read the store once', async () => {
    const w = await world();
    const key = await w.register();

    const first = await w.byId(key.kid);
    const second = await w.byId(key.kid);

    assert.strictEqual(first.reads, 1);
    assert.strictEqual(second.reads, 0);
    assert.deepStrictEqual(second.key, first.key);
    assert.strictEqual(first.key?.kid, key.kid);
  });

  it('reads the store again once the ttl has passed', async () => {
    const w = await world();
    const key = await w.register();
    await w.byId(key.kid);

    clock.advance(10 * SECOND - 1);
    assert.strictEqual((await w.byId(key.kid)).reads, 0, 'still cached just before the ttl');

    clock.advance(1);
    assert.strictEqual((await w.byId(key.kid)).reads, 1);
  });

  it('keeps a key 300 s with ttlSeconds 300, the schema maximum', async () => {
    const w = await world({ ttlSeconds: 300, maxEntries: 10_000 });
    const key = await w.register();
    await w.byId(key.kid);

    clock.advance(300 * SECOND - 1);
    assert.strictEqual((await w.byId(key.kid)).reads, 0, 'still cached just before the ttl');
    clock.advance(1);
    assert.strictEqual((await w.byId(key.kid)).reads, 1, 'read again at the ttl');
  });

  it('serves a revoked key with its revokedAt right after revoke, and publishes the revoke', async () => {
    const w = await world();
    const key = await w.register();
    const seen: string[] = [];
    w.bus.subscribe(({ tags }) => seen.push(...tags), () => undefined);
    assert.strictEqual((await w.byId(key.kid)).key?.revokedAt, undefined);

    assert.strictEqual(await w.registry.revoke(SVC, key.kid, clock.ctx()), true);

    const after = await w.byId(key.kid);
    assert.strictEqual(after.key?.revokedAt?.getTime(), clock.now().getTime());
    assert.deepStrictEqual(seen, [`authn:key:${key.kid}`]);
  });

  it('a published key change evicts that key and keeps the others', async () => {
    const w = await world();
    const a = await w.register();
    const b = await w.register();
    await w.byId(a.kid);
    await w.byId(b.kid);

    await w.bus.publish([credentialTag('key', a.kid)]);

    assert.strictEqual((await w.byId(a.kid)).reads, 1);
    assert.strictEqual((await w.byId(b.kid)).reads, 0);
  });

  it("a published identity change evicts that owner's keys and keeps the others", async () => {
    const w = await world();
    const mine = await w.register(SVC);
    const theirs = await w.register(OTHER);
    await w.byId(mine.kid);
    await w.byId(theirs.kid);

    await w.bus.publish([identityTag(SVC)]);

    assert.strictEqual((await w.byId(mine.kid)).reads, 1);
    assert.strictEqual((await w.byId(theirs.kid)).reads, 0);
  });

  it('finds a key registered right after a lookup missed it', async () => {
    const w = await world();
    const kp = generateKeyPair('EdDSA');
    assert.strictEqual((await w.byId('k-later')).key, null);

    const r = await w.registry.register({ owner: SVC, actor: ADMIN, jwk: kp.publicJwk, kid: 'k-later' }, clock.ctx());
    assert.ok(r.ok);

    assert.strictEqual((await w.byId('k-later')).key?.kid, 'k-later');
  });

  it('ttlSeconds 0 turns the cache off', async () => {
    const w = await world({ ttlSeconds: 0, maxEntries: 10_000 });
    const key = await w.register();
    for (let i = 0; i < 3; i++) {
      assert.strictEqual((await w.byId(key.kid)).reads, 1);
    }
  });
});
