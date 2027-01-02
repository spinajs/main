import assert from 'node:assert/strict';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { idBits } from '../helpers/index.js';
import { sha256 } from '@spinajs/util/crypto';
import { ALICE, BOB, NEW_PW, NOBODY, expectSameBody, routes, seedUser, send } from './steps.js';
import { defineCase, defineRule } from './types.js';
import type { AuthnRule } from './types.js';

const SECOND = 1000;

export const A11: AuthnRule = defineRule('A11', 'single-use secrets are strong, hashed, bound, short-lived and opaque', [
  defineCase({
    name: 'A11 a secret has at least 128 bits',
    facet: 'A11/store',
    needs: ['secrets', 'seed'],
    async run(h) {
      const a = await seedUser(h, ALICE);
      const issued: string[] = [];
      for (let i = 0; i < 50; i++) {
        issued.push(await h.secrets.issue(a, 'reset', 60));
      }
      assert.strictEqual(new Set(issued).size, 50, 'every secret is distinct');
      for (const x of issued) {
        assert.ok(idBits(x) >= 128, `${idBits(x)} bits`);
      }
    },
  }),
  defineCase({
    name: 'A11 only the SHA-256 of a secret is stored',
    facet: 'A11/store',
    needs: ['secrets', 'secretStorage', 'seed'],
    async run(h) {
      const a = await seedUser(h, ALICE);
      const x = await h.secrets.issue(a, 'reset', 60);
      const rows = await h.secretStorage.rows();
      assert.ok(
        rows.some((r) => r.hash === sha256(x)),
        'a row holds the SHA-256 hex of the secret',
      );
      assert.ok(!JSON.stringify(rows).includes(x), 'no row holds the raw secret');
    },
  }),
  defineCase({
    name: 'A11 a secret redeems once',
    facet: 'A11/store',
    needs: ['secrets', 'seed'],
    async run(h) {
      const a = await seedUser(h, ALICE);
      const x = await h.secrets.issue(a, 'reset', 60);
      assert.strictEqual(await h.secrets.redeem(a, 'reset', x), true);
      assert.strictEqual(await h.secrets.redeem(a, 'reset', x), false, 'a second redeem');
    },
  }),
  defineCase({
    name: 'A11 a secret is bound to its identity: other identity',
    facet: 'A11/store',
    needs: ['secrets', 'seed'],
    async run(h) {
      const a = await seedUser(h, ALICE);
      const b = await seedUser(h, BOB);
      const x = await h.secrets.issue(a, 'reset', 60);
      assert.strictEqual(await h.secrets.redeem(b, 'reset', x), false);
    },
  }),
  defineCase({
    name: 'A11 a secret is bound to its purpose',
    facet: 'A11/store',
    needs: ['secrets', 'seed'],
    async run(h) {
      const a = await seedUser(h, ALICE);
      const x = await h.secrets.issue(a, 'reset', 60);
      assert.strictEqual(await h.secrets.redeem(a, 'invite', x), false);
    },
  }),
  defineCase({
    name: 'A11 only the latest secret per purpose is live',
    facet: 'A11/store',
    needs: ['secrets', 'seed'],
    async run(h) {
      const a = await seedUser(h, ALICE);
      const x1 = await h.secrets.issue(a, 'reset', 60);
      const x2 = await h.secrets.issue(a, 'reset', 60);
      const i = await h.secrets.issue(a, 'invite', 60);
      assert.strictEqual(await h.secrets.redeem(a, 'reset', x1), false, 'the older reset secret');
      assert.strictEqual(await h.secrets.redeem(a, 'reset', x2), true);
      assert.strictEqual(await h.secrets.redeem(a, 'invite', i), true, 'another purpose is untouched');
    },
  }),
  defineCase({
    name: 'A11 one chosen value is live for several identities and purposes at once',
    facet: 'A11/store',
    needs: ['secrets', 'seed'],
    async run(h) {
      const a = await seedUser(h, ALICE);
      const b = await seedUser(h, BOB);
      // A store that cannot keep a chosen value returns a random one, so each redeem takes what its issue returned.
      const live: { readonly identity: IdentityRef; readonly purpose: string; readonly raw: string }[] = [];
      for (const [identity, purpose] of [
        [a, 'kit-code-1'],
        [a, 'kit-code-2'],
        [b, 'kit-code-1'],
      ] as const) {
        live.push({ identity, purpose, raw: await h.secrets.issue(identity, purpose, 60, '123456') });
      }
      assert.strictEqual(await h.secrets.redeem(b, 'kit-code-2', '123456'), false, 'a pair nothing was issued for');
      for (const { identity, purpose, raw } of live) {
        assert.strictEqual(await h.secrets.redeem(identity, purpose, raw), true, purpose);
        assert.strictEqual(await h.secrets.redeem(identity, purpose, raw), false, `${purpose}, a second redeem`);
      }
    },
  }),
  defineCase({
    name: 'A11 a secret expires',
    facet: 'A11/store',
    needs: ['secrets', 'seed', 'fakeDate'],
    async run(h, k) {
      const a = await seedUser(h, ALICE);
      const b = await seedUser(h, BOB);
      const x = await h.secrets.issue(a, 'reset', 60);
      const y = await h.secrets.issue(b, 'reset', 60);
      k.clock.advance(59 * SECOND);
      assert.strictEqual(await h.secrets.redeem(a, 'reset', x), true, 'live at +59 s');
      k.clock.advance(2 * SECOND);
      assert.strictEqual(await h.secrets.redeem(b, 'reset', y), false, 'expired at +61 s');
    },
  }),
  defineCase({
    name: 'A11 reset routes answer one shape',
    facet: 'A11/http',
    needs: ['http', 'http.routes.passwordResetRequest', 'http.routes.passwordReset', 'seed'],
    async run(h) {
      await seedUser(h, ALICE);
      const R = routes(h);
      const known = await send(h, R.passwordResetRequest(ALICE.login));
      const unknown = await send(h, R.passwordResetRequest(NOBODY));
      assert.ok(known.status >= 200 && known.status < 300, `reset request answered ${known.status}`);
      assert.strictEqual(known.status, unknown.status, 'reset request status');
      expectSameBody(h, known, unknown, 'reset request body');
      const wrongKnown = await send(h, R.passwordReset(ALICE.login, 'kit-wrong-secret', NEW_PW));
      const wrongUnknown = await send(h, R.passwordReset(NOBODY, 'kit-wrong-secret', NEW_PW));
      assert.strictEqual(wrongKnown.status, wrongUnknown.status, 'reset status');
      assert.ok(wrongKnown.status >= 400, `reset with a wrong secret answered ${wrongKnown.status}`);
      expectSameBody(h, wrongKnown, wrongUnknown, 'reset body');
    },
  }),
]);
