import 'mocha';
import assert from 'node:assert/strict';
import { ALL_CREDENTIALS_TAG, credentialTag, identityTag } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { FakeTransport, FakeWire, ProcessBus } from '@spinajs/message-bus/testing';

import { TokenValidationCache } from '../src/service/cache.js';
import type { ValidatedToken } from '../src/service/cache.js';

const DAY = 24 * 3600 * 1000;
const CACHE = { ttlSeconds: 10, maxEntries: 100 };
const ALICE: IdentityRef = { type: 'user', id: 'alice' };

const VALIDATION: ValidatedToken = {
  ok: true,
  method: 'token',
  identity: ALICE,
  token: { id: 't-1', owner: ALICE, name: 'ci', kind: 'pat', createdAt: new Date(0), expiresAt: new Date(Date.now() + DAY) },
};

describe('TokenValidationCache on the message bus', () => {
  const buses: ProcessBus[] = [];

  afterEach(async () => {
    for (const bus of buses.splice(0)) await bus.dispose();
  });

  const join = (wire: FakeWire, refusals = 0): ProcessBus => {
    const bus = new ProcessBus(new FakeTransport(wire, refusals));
    buses.push(bus);
    return bus;
  };

  /** One process that publishes, and the filled cache of another. */
  async function processes() {
    const wire = new FakeWire();
    const [here, there] = [join(wire), join(wire)];
    await Promise.all([here.live(), there.live()]);
    const cache = new TokenValidationCache(CACHE, there);
    const fill = (since = cache.mark()): void => cache.set('hash-1', VALIDATION, Date.now() + DAY, since);
    fill();
    const cached = (): boolean => cache.get('hash-1', Date.now()) !== undefined;
    assert.ok(cached());
    return { wire, here, cache, fill, cached };
  }

  for (const tag of [credentialTag('token', 't-1'), identityTag(ALICE), ALL_CREDENTIALS_TAG]) {
    it(`${tag} of another process evicts, and a validation in flight then stores nothing`, async () => {
      const p = await processes();
      const inFlight = p.cache.mark();

      await p.here.publish([tag]);
      assert.strictEqual(p.cached(), false);
      p.fill(inFlight);
      assert.strictEqual(p.cached(), false);

      p.fill();
      assert.ok(p.cached(), 'a validation that read after the message is stored');
    });
  }

  it('a tag of another package neither evicts nor keeps a validation in flight from being stored', async () => {
    const p = await processes();
    const inFlight = p.cache.mark();

    await p.here.publish(['rates:eur', 'authz:fs:change:x']);

    assert.ok(p.cached());
    assert.strictEqual(p.cache.mark(), inFlight);
  });

  it('a gap empties the cache and sends nothing', async () => {
    const p = await processes();

    p.wire.gaps.emit();

    assert.strictEqual(p.cached(), false);
    assert.deepStrictEqual(p.wire.sent, []);
  });

  it('drops what it cached before the process could listen', async () => {
    const wire = new FakeWire();
    const late = join(wire, 1);
    const cache = new TokenValidationCache(CACHE, late);
    cache.set('hash-1', VALIDATION, Date.now() + DAY, cache.mark());
    await join(wire).publish([credentialTag('token', 't-1')]);
    assert.ok(cache.get('hash-1', Date.now()), 'the message was not heard');

    await late.live();

    assert.strictEqual(cache.get('hash-1', Date.now()), undefined);
  });
});
