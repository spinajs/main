import assert from 'node:assert/strict';
import { httpLogin, is2xx, mintPat, probePrincipal } from './setup.js';
import { ALICE, NEW_PW, in4xx, routes, seedUser, send } from './steps.js';
import { defineCase, defineRule } from './types.js';
import type { AuthnRule, CaseKit, HarnessWith } from './types.js';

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
      await httpLogin(h, j1);
      await httpLogin(h, j2);
      const { plaintext: pat } = await mintPat(h, k, a);
      const res = await send(h, routes(h).passwordChange(ALICE.password, NEW_PW), j1);
      assert.ok(is2xx(res.status), `the change answered ${res.status}`);
      assert.strictEqual((await probePrincipal(h, j1))?.id, a.id, 'the changing session stays');
      assert.strictEqual(await probePrincipal(h, j2), null, 'the other session is revoked');
      assert.strictEqual(await tokenOk(h, k, pat), true, 'the API token is valid');
      assert.strictEqual((await send(h, routes(h).login(ALICE.login, NEW_PW))).status, 200, 'the new password logs in');
      assert.ok(in4xx((await send(h, routes(h).login(ALICE.login, ALICE.password))).status), 'the old password is refused');
    },
  }),
]);
