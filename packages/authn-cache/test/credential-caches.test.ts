import 'mocha';
import { expect } from 'chai';
import type { CredentialChange, IdentityRef, KeyRecord } from '@spinajs/authn/contracts';
import { CachedKeyStore, MemoryKeyStore } from '@spinajs/authn-keys';
import { TokenValidationCache } from '@spinajs/authn-token';
import type { ValidatedToken } from '@spinajs/authn-token';
import { InProcessTagBus } from '@spinajs/cache';
import type { Node } from './support/node.js';
import { pair } from './support/node.js';

const DAY = 24 * 3600 * 1000;
const CACHE = { ttlSeconds: 10, maxEntries: 100 };
const ALICE: IdentityRef = { type: 'user', id: 'alice' };

const VALIDATION: ValidatedToken = {
  ok: true,
  method: 'token',
  identity: ALICE,
  token: { id: 't-1', owner: ALICE, name: 'ci', kind: 'pat', createdAt: new Date(0), expiresAt: new Date(Date.now() + DAY) },
};

const KEY: KeyRecord = {
  alg: 'EdDSA',
  jwk: { kty: 'OKP', crv: 'Ed25519', x: '11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo' },
  kid: 'k-1',
  owner: { type: 'service', id: 'svc' },
  thumbprint: 'tp-1',
  createdAt: new Date(0),
};

const TOKEN_CHANGES: readonly CredentialChange[] = [
  { kind: 'token', id: 't-1' },
  { kind: 'identity', identity: ALICE },
];

describe("authn's credential caches on two processes", () => {
  const nodes: Node[] = [];

  async function processes(): Promise<readonly [Node, Node]> {
    const both = await pair(new InProcessTagBus());
    nodes.push(...both);
    return both;
  }

  afterEach(async () => {
    for (const node of nodes.splice(0)) await node.dispose();
  });

  const fill = (cache: TokenValidationCache): void => cache.set('hash-1', VALIDATION, Date.now() + DAY, cache.mark());
  const cached = (cache: TokenValidationCache): ValidatedToken | undefined => cache.get('hash-1', Date.now());

  for (const change of TOKEN_CHANGES) {
    it(`the ${change.kind} change published on one process empties the token validation cache of the other`, async () => {
      const [a, b] = await processes();
      const here = new TokenValidationCache(CACHE, a);
      const there = new TokenValidationCache(CACHE, b);
      fill(here);
      fill(there);
      expect(cached(there)).to.eq(VALIDATION);

      await a.publish(change);

      expect([cached(here), cached(there)]).to.deep.eq([undefined, undefined]);
      here.dispose();
      there.dispose();
    });
  }

  it('a validation in flight on one process when the change arrives from the other stores nothing', async () => {
    const [a, b] = await processes();
    const there = new TokenValidationCache(CACHE, b);
    // b read the token rows before the revocation reached it.
    const since = there.mark();

    await a.publish({ kind: 'token', id: 't-1' });
    there.set('hash-1', VALIDATION, Date.now() + DAY, since);

    expect(cached(there)).to.eq(undefined);
    there.dispose();
  });

  it('a key revoked on one process is read again from the store on the other, and found revoked', async () => {
    const [a, b] = await processes();
    const shared = new MemoryKeyStore();
    const here = new CachedKeyStore(shared, CACHE, a);
    const there = new CachedKeyStore(shared, CACHE, b);
    await here.insert(KEY);
    expect((await there.get(KEY.kid))?.revokedAt).to.eq(undefined);

    await here.revoke(KEY.owner, KEY.kid, new Date(1000));
    expect((await there.get(KEY.kid))?.revokedAt, 'served from the cache of the other process until a change arrives').to.eq(undefined);
    // What DefaultKeyRegistry.changed publishes after the store revoked the key.
    await a.publish({ kind: 'key', id: KEY.kid });

    expect((await there.get(KEY.kid))?.revokedAt).to.deep.eq(new Date(1000));
    await here.dispose();
    await there.dispose();
  });
});
