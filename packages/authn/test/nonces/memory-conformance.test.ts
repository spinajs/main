import assert from 'node:assert/strict';
import 'mocha';
import { InvalidArgument } from '@spinajs/exceptions';
import { runNonceStoreConformance } from '@spinajs/authn-testing';

import { MemoryNonceStore } from '../../src/nonces/index.js';

runNonceStoreConformance('MemoryNonceStore conformance', async () => new MemoryNonceStore());

describe('MemoryNonceStore', () => {
  it('counts a key in code points, and refuses an empty key and a date it cannot compare', async () => {
    const store = new MemoryNonceStore();
    const now = new Date('2026-06-01T10:00:00.000Z');
    const expiresAt = new Date('2026-06-01T10:01:00.000Z');

    assert.strictEqual(await store.claim('😀'.repeat(160), expiresAt, now), true);
    await assert.rejects(store.claim('', expiresAt, now), InvalidArgument);
    await assert.rejects(store.claim('x', new Date(NaN), now), InvalidArgument);
    await assert.rejects(store.claim('x', new Date(Date.UTC(10000, 0, 1)), now), InvalidArgument);
    await assert.rejects(store.claim('x', expiresAt, 'now' as unknown as Date), InvalidArgument);
  });
});
