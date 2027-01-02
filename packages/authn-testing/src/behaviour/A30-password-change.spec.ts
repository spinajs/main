import assert from 'node:assert/strict';
import type { IdentityRef } from '@spinajs/authn/contracts';
import type { ProbeBody } from '../harness/http.js';
import { ALICE, NEW_PW, in4xx, probe, routes, seedUser, send } from './steps.js';
import { defineCase, defineRule } from './types.js';
import type { AuthnRule, CaseKit, HarnessWith } from './types.js';

const DAY = 86_400_000;

async function mintPat(h: HarnessWith<'tokens'>, k: CaseKit, owner: IdentityRef): Promise<string> {
  const t = await h.tokens.create(owner, { name: 'kit', kind: 'pat', expiresAt: new Date(k.clock.now().getTime() + DAY) }, k.ctx());
  assert.ok(t.ok, `the token is minted: ${JSON.stringify(t)}`);
  return t.plaintext;
}

const tokenOk = async (h: HarnessWith<'tokens'>, k: CaseKit, plaintext: string): Promise<boolean> => (await h.tokens.validate(plaintext, k.ctx({ purpose: 'request' }))).ok;

export const A30: AuthnRule = defineRule('A30', 'a voluntary change keeps tokens and ends other sessions', [
  defineCase({
    name: 'A30 PATCH /user/password keeps API tokens and revokes the other sessions',
    facet: 'A30/http',
    needs: ['http', 'tokens', 'seed', 'http.routes.login', 'http.routes.passwordChange'],
    async run(h, k) {
      const a = await seedUser(h, ALICE);
      const j1 = k.jar();
      const j2 = k.jar();
      assert.strictEqual((await send(h, routes(h).login(ALICE.login, ALICE.password), j1)).status, 200);
      assert.strictEqual((await send(h, routes(h).login(ALICE.login, ALICE.password), j2)).status, 200);
      const pat = await mintPat(h, k, a);
      const res = await send(h, routes(h).passwordChange(ALICE.password, NEW_PW), j1);
      assert.ok(res.status >= 200 && res.status < 300, `the change answered ${res.status}`);
      assert.strictEqual(((await send(h, probe(h, 'GET'), j1)).body as ProbeBody).principal?.id, a.id, 'the changing session stays');
      assert.strictEqual(((await send(h, probe(h, 'GET'), j2)).body as ProbeBody).principal, null, 'the other session is revoked');
      assert.strictEqual(await tokenOk(h, k, pat), true, 'the API token is valid');
      assert.strictEqual((await send(h, routes(h).login(ALICE.login, NEW_PW))).status, 200, 'the new password logs in');
      assert.ok(in4xx((await send(h, routes(h).login(ALICE.login, ALICE.password))).status), 'the old password is refused');
    },
  }),
]);
