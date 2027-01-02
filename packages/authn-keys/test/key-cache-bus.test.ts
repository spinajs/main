import 'mocha';
import assert from 'node:assert/strict';
import { ALL_CREDENTIALS_TAG, credentialTag, identityTag } from '@spinajs/authn/contracts';
import type { KeyRecord } from '@spinajs/authn/contracts';
import { FakeClock, MemoryKeyStore } from '@spinajs/authn-testing';
import { CacheStore, MemoryCacheStore } from '@spinajs/cache';
import { Injectable, NewInstance } from '@spinajs/di';
import { FakeTransport, FakeWire, ProcessBus } from '@spinajs/message-bus/testing';
import { disposeTestApps } from '@spinajs/testing';

import { keysApp } from './support/keys-app.js';

const KEY: KeyRecord = {
  alg: 'EdDSA',
  jwk: { kty: 'OKP', crv: 'Ed25519', x: '11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo' },
  kid: 'k-1',
  owner: { type: 'service', id: 'svc' },
  thumbprint: 'tp-1',
  createdAt: new Date(0),
};
const OTHER: KeyRecord = { ...KEY, kid: 'k-2', thumbprint: 'tp-2' };

/** A MemoryKeyStore that counts its reads and can hold them until released. */
class HeldKeyStore extends MemoryKeyStore {
  public reads = 0;
  public hold: Promise<void> | undefined;

  async get(kid: string): Promise<KeyRecord | null> {
    this.reads++;
    if (this.hold) {
      await this.hold;
    }
    return super.get(kid);
  }
}

/** The store of another cache, which takes no bump before `gate` resolves. */
@NewInstance()
@Injectable(CacheStore)
class HeldBumpStore extends MemoryCacheStore {
  public static gate = Promise.resolve();

  public override async bump(tags: readonly string[]): Promise<void> {
    await HeldBumpStore.gate;
    await super.bump(tags);
  }
}

describe('the key cache on the message bus', () => {
  afterEach(disposeTestApps);

  /** Two processes over one store of keys. */
  async function processes(caches: Record<string, unknown> = {}) {
    const wire = new FakeWire();
    const store = new HeldKeyStore();
    await store.insert(KEY);
    await store.insert(OTHER);
    const clock = new FakeClock();
    const buses = [new ProcessBus(new FakeTransport(wire)), new ProcessBus(new FakeTransport(wire))];
    await Promise.all(buses.map((bus) => bus.live()));
    const [here, there] = (await Promise.all(buses.map((bus) => keysApp({}, { store, bus, caches })))).map((app) => app.registry);
    for (const registry of [here, there]) assert.strictEqual((await registry.byId(KEY.kid))?.revokedAt, undefined);
    const revoked = async () => Promise.all([here, there].map(async (registry) => (await registry.byId(KEY.kid))?.revokedAt !== undefined));
    return { wire, store, buses, here, revoke: () => here.revoke(KEY.owner, KEY.kid, clock.ctx()), revoked };
  }

  it('a key revoked on one process is revoked on the other', async () => {
    const p = await processes();

    assert.strictEqual(await p.revoke(), true);

    assert.deepStrictEqual(await p.revoked(), [true, true]);
    assert.deepStrictEqual(p.wire.sent.map(({ tags }) => tags), [['authn:key:k-1']]);
  });

  it('a revoke that the transport refuses holds here', async () => {
    const p = await processes();
    p.wire.down = true;

    assert.strictEqual(await p.revoke(), true);

    assert.deepStrictEqual(await p.revoked(), [true, false]);
  });

  it('a revoke holds on both while the store of another cache hangs', async () => {
    const slow = Promise.withResolvers<void>();
    HeldBumpStore.gate = slow.promise;
    const p = await processes({ slow: { store: HeldBumpStore.name } });

    const revoking = p.revoke();
    while (p.wire.sent.length === 0) await new Promise(setImmediate);

    assert.deepStrictEqual(await p.revoked(), [true, true]);
    slow.resolve();
    assert.strictEqual(await revoking, true);
  });

  it('a revoke after the bus is disposed holds here', async () => {
    const p = await processes();
    await p.buses[0].dispose();

    assert.strictEqual(await p.revoke(), true);

    assert.deepStrictEqual(await p.revoked(), [true, false]);
  });

  it('a gap empties the cache', async () => {
    const p = await processes();
    await p.store.revoke(KEY.owner, KEY.kid, new Date(1000));
    assert.deepStrictEqual(await p.revoked(), [false, false], 'served from the cache');

    p.wire.gaps.emit();

    assert.deepStrictEqual(await p.revoked(), [true, true]);
  });

  it('drops what it cached before the process could listen', async () => {
    const store = new MemoryKeyStore();
    await store.insert(KEY);
    const late = new ProcessBus(new FakeTransport(new FakeWire(), 1));
    const { registry } = await keysApp({}, { store, bus: late });
    await registry.byId(KEY.kid);
    await store.revoke(KEY.owner, KEY.kid, new Date(1000));
    assert.strictEqual((await registry.byId(KEY.kid))?.revokedAt, undefined, 'served from the cache');

    await late.live();

    assert.deepStrictEqual((await registry.byId(KEY.kid))?.revokedAt, new Date(1000));
  });

  for (const [what, tag] of [
    ['authn:all', ALL_CREDENTIALS_TAG],
    ['the tag of the key', credentialTag('key', KEY.kid)],
    ['the tag of its owner', identityTag(KEY.owner)],
  ]) {
    it(`a read that ${what} overtook stores nothing`, async () => {
      const store = new HeldKeyStore();
      await store.insert(KEY);
      const bus = new ProcessBus(new FakeTransport(new FakeWire()));
      await bus.live();
      const { registry } = await keysApp({}, { store, bus });
      const held = Promise.withResolvers<void>();
      store.hold = held.promise;
      const reading = registry.byId(KEY.kid);
      while (store.reads === 0) await new Promise(setImmediate);

      await bus.publish([tag]);
      store.hold = undefined;
      held.resolve();
      await reading;

      await registry.byId(KEY.kid);
      assert.strictEqual(store.reads, 2);
      await registry.byId(KEY.kid);
      assert.strictEqual(store.reads, 2, 'the second read is stored');
    });
  }

  it('authn:all empties it, a tag of another package does not', async () => {
    const p = await processes();
    const readsAfter = async (tag: string) => {
      await p.buses[1].publish([tag]);
      const before = p.store.reads;
      await p.here.byId(KEY.kid);
      return p.store.reads - before;
    };

    assert.strictEqual(await readsAfter('rates:eur'), 0);
    assert.strictEqual(await readsAfter(ALL_CREDENTIALS_TAG), 1);
  });
});
