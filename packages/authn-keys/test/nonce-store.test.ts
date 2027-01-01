import 'mocha';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { NonceStore } from '@spinajs/authn/contracts';
import { MemoryNonceStore } from '@spinajs/authn/nonces';
import { DbNonceStore } from '@spinajs/authn-orm';
import { HttpSignatureStrategy, JwsAssertionStrategy } from '../src/index.js';
import { keysApp } from './support/keys-app.js';
import { createTestApp, disposeTestApps } from '@spinajs/testing';
import { KIT_AUDIENCE, keysWorld } from './harness.js';
import type { StoreKind } from './harness.js';

/** The store holds values that were accepted before a deploy, so this text must not change. */
const storedKey = (scope: string, kid: string, value: string) => `${scope}:${createHash('sha256').update(`${kid}\n${value}`).digest('base64url')}`;

function claimAgain({ p, clock }: Awaited<ReturnType<typeof keysWorld>>, key: string): Promise<boolean> {
  const later = clock.now().getTime() + 1000;
  return p.nonces.claim(key, new Date(later + 60_000), new Date(later));
}

describe('key strategies resolve the core NonceStore', () => {
  afterEach(disposeTestApps);

  describe('without a registered NonceStore', () => {
    // authn-orm registers its store at import, as in an application that does not have the package.
    beforeEach(() => createTestApp({ bootstrap: false, register: (container) => container.unregister(NonceStore, DbNonceStore) }));

    for (const Strategy of [JwsAssertionStrategy, HttpSignatureStrategy]) {
      it(`${Strategy.name} refuses to boot and names @spinajs/authn-orm`, async () => {
        const app = await keysApp({ keys: { assertion: { audience: KIT_AUDIENCE } } }, { nonces: null });
        await assert.rejects(app.resolve<HttpSignatureStrategy | JwsAssertionStrategy>(Strategy), /@spinajs\/authn-orm/);
      });
    }
  });

  for (const [label, kind] of [
    ['DbNonceStore', 'sqlite'],
    ['an explicitly registered MemoryNonceStore', 'memory'],
  ] as [string, StoreKind][]) {
    describe(`replay protection with ${label}`, function () {
      this.timeout(30000);

      it('accepts a JWS assertion jti once and holds it in the store', async () => {
        const w = await keysWorld({ kind });
        assert.ok(w.p.nonces instanceof (kind === 'sqlite' ? DbNonceStore : MemoryNonceStore));
        const { kp, kid } = await w.add();
        const jti = randomUUID();
        const verify = () => w.p.strategies[0].verify(w.assertion(kp, kid, { jti }), w.ctx());

        assert.ok((await verify()).ok);
        assert.deepStrictEqual(await verify(), { ok: false, reason: 'invalid_credentials' });
        assert.strictEqual(await claimAgain(w, storedKey('jti', kid, jti)), false);
      });

      it('accepts an HTTP signature nonce once and holds it in the store', async () => {
        const w = await keysWorld({ kind });
        const { kp, kid } = await w.add();
        const nonce = randomUUID();
        const verify = () => w.p.strategies[1].verify(w.cred(w.signed(kp, kid, { nonce })), w.ctx());

        assert.ok((await verify()).ok);
        assert.deepStrictEqual(await verify(), { ok: false, reason: 'invalid_credentials' });
        assert.strictEqual(await claimAgain(w, storedKey('sig', kid, nonce)), false);
      });
    });
  }
});
