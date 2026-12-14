import 'mocha';
import assert from 'node:assert/strict';
import { InProcessCredentialChangeBus } from '@spinajs/authn/bus';
import type { KeyRecord } from '@spinajs/authn/contracts';

import { CachedKeyStore } from '../src/registry/cache.js';
import { MemoryKeyStore } from '../src/registry/store.js';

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

describe("CachedKeyStore and an 'all' change", () => {
  it('empties the cache, and a read that started before the change stores nothing', async () => {
    const inner = new HeldKeyStore();
    await inner.insert(KEY);
    await inner.insert(OTHER);
    const bus = new InProcessCredentialChangeBus();
    const cache = new CachedKeyStore(inner, { ttlSeconds: 10, maxEntries: 100 }, bus);
    await cache.get(KEY.kid);
    let release: () => void = () => undefined;
    inner.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reading = cache.get(OTHER.kid);

    await bus.publish({ kind: 'all' });
    inner.hold = undefined;
    release();
    await reading;
    const before = inner.reads;
    await cache.get(KEY.kid);
    await cache.get(OTHER.kid);

    assert.strictEqual(inner.reads - before, 2, 'both kids are read from the store again');
    await cache.dispose();
  });
});
