import 'mocha';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { DI } from '@spinajs/di';
import { NonceStore } from '@spinajs/authn/contracts';
import type { AuthnContext, Credentials, KeyOwner } from '@spinajs/authn/contracts';
import { MemoryNonceStore } from '@spinajs/authn/nonces';
import { DbNonceStore } from '@spinajs/authn-orm';
import { FakeClock, generateKeyPair, signCompactJws, signHttpRequest } from '@spinajs/authn-testing';
import type { KitKeyPair } from '@spinajs/authn-testing';
import { HttpSignatureStrategy, JwsAssertionStrategy, assertionIssuer } from '../src/index.js';
import { keysApp } from './support/keys-app.js';
import { disposeTestApps } from '@spinajs/testing';
import { KIT_AUDIENCE, keysParts } from './harness.js';
import type { KeysParts, StoreKind } from './harness.js';

const SVC: KeyOwner & { type: 'service' } = { type: 'service', id: 'runner-1' };
const ADMIN = { type: 'user', id: 'admin' };
const TARGET = 'https://api.kit.test/v1/items';
const BODY = Buffer.from('{"a":1}', 'utf8');

/** The store holds values that were accepted before a deploy, so this text must not change. */
const storedKey = (scope: string, kid: string, value: string) => `${scope}:${createHash('sha256').update(`${kid}\n${value}`).digest('base64url')}`;

async function registered(p: KeysParts, clock: FakeClock, kp: KitKeyPair = generateKeyPair('EdDSA')) {
  const ctx = (): AuthnContext => clock.ctx({ purpose: 'request' });
  const r = await p.registry.register({ owner: SVC, actor: ADMIN, jwk: kp.publicJwk }, ctx());
  assert.ok(r.ok);
  const nowS = Math.floor(clock.now().getTime() / 1000);
  return { kp, kid: r.key.kid, ctx, nowS };
}

describe('key strategies resolve the core NonceStore', () => {
  afterEach(disposeTestApps);

  describe('without a registered NonceStore', () => {
    // authn-orm registers its store at import, as in an application that does not have the package.
    before(() => {
      DI.unregister(NonceStore, DbNonceStore);
    });
    after(() => {
      DI.register(DbNonceStore).as(NonceStore);
    });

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
        const clock = new FakeClock();
        const p = await keysParts({}, kind);
        assert.ok(p.nonces instanceof (kind === 'sqlite' ? DbNonceStore : MemoryNonceStore));
        const { kp, kid, ctx, nowS } = await registered(p, clock);
        const strategy = p.strategies.find((s) => s instanceof JwsAssertionStrategy) as JwsAssertionStrategy;
        const jti = randomUUID();
        const cred = (): Credentials => ({ kind: 'jws-assertion', jws: signCompactJws({ alg: kp.alg, kid, typ: 'spinajs-client+jwt' }, { iss: assertionIssuer(SVC), aud: KIT_AUDIENCE, iat: nowS, exp: nowS + 60, jti }, kp) });

        assert.ok((await strategy.verify(cred(), ctx())).ok);
        assert.deepStrictEqual(await strategy.verify(cred(), ctx()), { ok: false, reason: 'invalid_credentials' });
        const stillLive = new Date(clock.now().getTime() + 1000);
        assert.strictEqual(await p.nonces.claim(storedKey('jti', kid, jti), new Date(stillLive.getTime() + 60_000), stillLive), false);
      });

      it('accepts an HTTP signature nonce once and holds it in the store', async () => {
        const clock = new FakeClock();
        const p = await keysParts({}, kind);
        const { kp, kid, ctx, nowS } = await registered(p, clock);
        const strategy = p.strategies.find((s) => s instanceof HttpSignatureStrategy) as HttpSignatureStrategy;
        const nonce = randomUUID();
        const cred = (): Credentials => ({ kind: 'http-signature', request: signHttpRequest({ method: 'POST', targetUri: TARGET, headers: { 'content-type': 'application/json' }, body: BODY }, kp, kid, { created: nowS, expires: nowS + 300, nonce }) });

        assert.ok((await strategy.verify(cred(), ctx())).ok);
        assert.deepStrictEqual(await strategy.verify(cred(), ctx()), { ok: false, reason: 'invalid_credentials' });
        const stillLive = new Date(clock.now().getTime() + 1000);
        assert.strictEqual(await p.nonces.claim(storedKey('sig', kid, nonce), new Date(stillLive.getTime() + 60_000), stillLive), false);
      });
    });
  }
});
