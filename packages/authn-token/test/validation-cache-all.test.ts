import 'mocha';
import assert from 'node:assert/strict';
import { InProcessCredentialChangeBus } from '@spinajs/authn/bus';
import type { IdentityRef } from '@spinajs/authn/contracts';

import { TokenValidationCache } from '../src/service/cache.js';
import type { ValidatedToken } from '../src/service/cache.js';

const DAY = 24 * 3600 * 1000;
const ALICE: IdentityRef = { type: 'user', id: 'alice' };
const BOB: IdentityRef = { type: 'user', id: 'bob' };

function validation(id: string, owner: IdentityRef): ValidatedToken {
  return { ok: true, method: 'token', identity: owner, token: { id, owner, name: 'ci', kind: 'pat', createdAt: new Date(0), expiresAt: new Date(Date.now() + DAY) } };
}

describe("TokenValidationCache and an 'all' change", () => {
  it('empties the cache, and a validation that read before the change stores nothing', async () => {
    const bus = new InProcessCredentialChangeBus();
    const cache = new TokenValidationCache({ ttlSeconds: 10, maxEntries: 100 }, bus);
    const now = Date.now();
    cache.set('hash-a', validation('t-a', ALICE), now + DAY, cache.mark());
    cache.set('hash-b', validation('t-b', BOB), now + DAY, cache.mark());
    const inFlight = cache.mark();

    await bus.publish({ kind: 'all' });
    cache.set('hash-c', validation('t-c', ALICE), now + DAY, inFlight);

    assert.deepStrictEqual([cache.get('hash-a', now), cache.get('hash-b', now), cache.get('hash-c', now)], [undefined, undefined, undefined]);
    cache.set('hash-c', validation('t-c', ALICE), now + DAY, cache.mark());
    assert.ok(cache.get('hash-c', now), 'a validation that read after the change is stored');
    cache.dispose();
  });
});
