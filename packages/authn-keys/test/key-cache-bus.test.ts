import 'mocha';
import assert from 'node:assert/strict';
import { AuthnAudit } from '@spinajs/authn/audit';
import { ALL_CREDENTIALS_TAG } from '@spinajs/authn/contracts';
import type { KeyRecord } from '@spinajs/authn/contracts';
import { FakeBackoffThrottle, FakeClock, MemorySecretStore, RecordingEventListener, throttleParams } from '@spinajs/authn-testing';
import { DI, Injectable, NewInstance } from '@spinajs/di';
import { Log, LogTarget } from '@spinajs/log';
import type { ICommonTargetOptions, ILogEntry } from '@spinajs/log';
import { FakeTransport, FakeWire, ProcessBus } from '@spinajs/message-bus/testing';

import { CachedKeyStore } from '../src/registry/cache.js';
import { DefaultKeyRegistry, MemoryKeyStore } from '../src/registry/index.js';
import { bootSqlite } from './db.js';
import { keysOptionsFor } from './support/keys-options.js';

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

@NewInstance()
@Injectable('KeyBusRecorder')
class Recorder extends LogTarget<ICommonTargetOptions> {
  public readonly entries: ILogEntry[] = [];

  public write(entry: ILogEntry): void {
    this.entries.push(entry);
  }
}

describe('the key cache on the message bus', () => {
  /** Two processes over one store of keys. */
  async function processes() {
    const wire = new FakeWire();
    const store = new HeldKeyStore();
    await store.insert(KEY);
    await store.insert(OTHER);
    const clock = new FakeClock();
    const buses = [new ProcessBus(new FakeTransport(wire)), new ProcessBus(new FakeTransport(wire))];
    await Promise.all(buses.map((bus) => bus.live()));
    const [here, there] = buses.map(
      (bus) =>
        new DefaultKeyRegistry({
          store,
          secrets: new MemorySecretStore(),
          throttle: new FakeBackoffThrottle(throttleParams()),
          audit: AuthnAudit.over([new RecordingEventListener()]),
          options: keysOptionsFor({ assertion: { audience: 'https://keys.bus.test' }, cache: { ttlSeconds: 10, maxEntries: 100 } }),
          bus,
        }),
    );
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

  it('a revoke that the transport refuses holds here, and is logged', async () => {
    const p = await processes();
    p.wire.down = true;
    await bootSqlite();
    const log = DI.resolve(Log, ['authn-keys']);
    const recorder = log.addTarget({ name: 'KeyBus', type: 'KeyBusRecorder' }, { level: 'error' }) as Recorder;

    assert.strictEqual(await p.revoke(), true);
    await log.removeTarget('KeyBus');

    assert.deepStrictEqual(await p.revoked(), [true, false]);
    assert.deepStrictEqual(
      recorder.entries.map(({ Variables }) => Variables.kid),
      [KEY.kid],
    );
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
    const cache = new CachedKeyStore(store, { ttlSeconds: 10, maxEntries: 100 }, late);
    await cache.get(KEY.kid);
    await store.revoke(KEY.owner, KEY.kid, new Date(1000));
    assert.strictEqual((await cache.get(KEY.kid))?.revokedAt, undefined, 'served from the cache');

    await late.live();

    assert.deepStrictEqual((await cache.get(KEY.kid))?.revokedAt, new Date(1000));
    await cache.dispose();
    await late.dispose();
  });

  it('authn:all empties it, and a read that started before stores nothing; a tag of another package does neither', async () => {
    const store = new HeldKeyStore();
    await store.insert(KEY);
    await store.insert(OTHER);
    const bus = new ProcessBus(new FakeTransport(new FakeWire()));
    await bus.live();

    for (const [tag, reads] of [[ALL_CREDENTIALS_TAG, 2], ['rates:eur', 0]] as const) {
      const cache = new CachedKeyStore(store, { ttlSeconds: 10, maxEntries: 100 }, bus);
      await cache.get(KEY.kid);
      const held = Promise.withResolvers<void>();
      store.hold = held.promise;
      const reading = cache.get(OTHER.kid);
      await bus.publish([tag]);
      store.hold = undefined;
      held.resolve();
      await reading;
      const before = store.reads;
      await cache.get(KEY.kid);
      await cache.get(OTHER.kid);

      assert.strictEqual(store.reads - before, reads, tag);
      await cache.dispose();
    }
  });
});
