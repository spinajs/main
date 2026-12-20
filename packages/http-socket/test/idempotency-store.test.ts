import 'mocha';
import { expect } from 'chai';
import { assertIdempotencyConfig } from '../src/idempotency.js';
import { startServer } from './harness.js';

describe('http.socket.idempotency checks', () => {
  it('refuses a missing service, a non-positive TTL and a non-integer or non-positive maxEntries', () => {
    const good = { service: 'MemoryIdempotencyStore', ttlMs: 600_000, maxEntries: 100_000 };
    expect(() => assertIdempotencyConfig(good)).not.to.throw();

    for (const bad of [{ ...good, service: '' }, { ...good, ttlMs: 0 }, { ...good, ttlMs: Number.NaN }, { ...good, ttlMs: 2 ** 31 }, { ...good, ttlMs: Number.POSITIVE_INFINITY }, { ...good, ttlMs: -1 }, { ...good, maxEntries: 0 }, { ...good, maxEntries: -1 }, { ...good, maxEntries: Number.NaN }, { ...good, maxEntries: 1.5 }]) {
      expect(() => assertIdempotencyConfig(bad), String(bad.ttlMs) + ' ' + String(bad.maxEntries)).to.throw(RangeError);
    }
  });

  it('fails the server start on a bad idempotency config', async () => {
    await expect(startServer({ http: { socket: { idempotency: { ttlMs: -1 } } } })).to.be.rejectedWith(RangeError, 'http.socket.idempotency.ttlMs');
  });
});
