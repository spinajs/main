import assert from 'node:assert/strict';
import type { IdentityRef, TokenCreateOptions } from '@spinajs/authn/contracts';
import type { Harness } from '../harness/ports.js';
import { idBits } from '../helpers/index.js';
import { sha256 } from '@spinajs/util/crypto';
import { ALICE, probe, seedUser, send } from './steps.js';
import { defineCase, defineRule, table } from './types.js';
import type { AuthnRule, CaseKit } from './types.js';

type WithTokens = Harness & Required<Pick<Harness, 'tokens' | 'seed'>>;
type Pat = Extract<TokenCreateOptions, { kind: 'pat' | 'service' }>;

const SECOND = 1000;
const DAY = 86_400 * SECOND;
const MAX_TTL_DAYS = 90;

const after = (k: CaseKit, ms: number): Date => new Date(k.clock.now().getTime() + ms);

/** A valid personal token of `owner`, one day ahead. */
async function mint(h: WithTokens, k: CaseKit, owner: IdentityRef, over: Partial<Pat> = {}) {
  const t = await h.tokens.create(owner, { name: 'kit', kind: 'pat', expiresAt: after(k, DAY), ...over }, k.ctx());
  assert.ok(t.ok, `the token is minted: ${JSON.stringify(t)}`);
  return t;
}

const bearer = (plaintext: string) => ({ authorization: `Bearer ${plaintext}` });

const STATUS_ROWS = [
  { label: 'banned', status: { banned: true } },
  { label: 'inactive', status: { active: false } },
  { label: 'deleted', status: { deleted: true } },
] as const;

const HEADER_ROWS = [
  { label: 'authorization bearer', headers: bearer },
  { label: 'x-api-key', headers: (plaintext: string) => ({ 'x-api-key': plaintext }) },
] as const;

export const A14: AuthnRule = defineRule('A14', 'API tokens are strong, bounded, revocable and checked on every use', [
  defineCase({
    name: 'A14 a token has the prefix and at least 256 bits',
    facet: 'A14/token',
    needs: ['tokens', 'seed'],
    async run(h, k) {
      const a = await seedUser(h, ALICE);
      const t = await mint(h, k, a);
      assert.ok(t.plaintext.startsWith('spt_'), 'prefix spt_');
      assert.ok(idBits(t.plaintext.slice(4)) >= 256, `${idBits(t.plaintext.slice(4))} bits`);
    },
  }),
  defineCase({
    name: 'A14 a token beyond maxTtlDays is refused',
    facet: 'A14/token',
    needs: ['tokens', 'seed'],
    config: { authn: { token: { maxTtlDays: MAX_TTL_DAYS } } },
    async run(h, k) {
      const a = await seedUser(h, ALICE);
      const t = await h.tokens.create(a, { name: 'kit', kind: 'pat', expiresAt: after(k, MAX_TTL_DAYS * DAY + SECOND) }, k.ctx());
      assert.deepStrictEqual({ ...t }, { ok: false, reason: 'invalid_expiry' });
      assert.strictEqual((await h.tokens.list(a)).length, 0, 'no token was stored');
    },
  }),
  defineCase({
    name: 'A14 an expiry of exactly maxTtlDays is accepted',
    facet: 'A14/token',
    needs: ['tokens', 'seed'],
    config: { authn: { token: { maxTtlDays: MAX_TTL_DAYS } } },
    async run(h, k) {
      const a = await seedUser(h, ALICE);
      await mint(h, k, a, { expiresAt: after(k, MAX_TTL_DAYS * DAY) });
    },
  }),
  defineCase({
    name: 'A14 the list holds no hash of a token',
    facet: 'A14/token',
    needs: ['tokens', 'seed'],
    async run(h, k) {
      const a = await seedUser(h, ALICE);
      const t = await mint(h, k, a);
      const listed = await h.tokens.list(a);
      assert.strictEqual(listed.length, 1);
      assert.ok(!JSON.stringify(listed).includes(sha256(t.plaintext)));
    },
  }),
  table(STATUS_ROWS, (row) =>
    defineCase({
      name: `A14 each use checks the owner's status: ${row.label}`,
      facet: 'A14/token',
      needs: ['tokens', 'seed'],
      async run(h, k) {
        const a = await seedUser(h, ALICE);
        const t = await mint(h, k, a);
        const request = () => h.tokens.validate(t.plaintext, k.ctx({ purpose: 'request' }));
        await h.seed.setStatus(a, row.status);
        assert.strictEqual((await request()).ok, false, `a ${row.label} owner`);
        await h.seed.setStatus(a, { active: true, banned: false, deleted: false });
        assert.strictEqual((await request()).ok, true, 'the owner is restored');
      },
    }),
  ),
  table(HEADER_ROWS, (row) =>
    defineCase({
      name: `A14 a token authenticates a request: ${row.label}`,
      facet: 'A14/http',
      needs: ['http', 'tokens', 'seed'],
      async run(h, k) {
        const a = await seedUser(h, ALICE);
        const t = await mint(h, k, a);
        const res = await send(h, { ...probe(h, 'GET'), headers: row.headers(t.plaintext) });
        const body = res.body as { principal?: { id?: string } | null };
        assert.strictEqual(body.principal?.id, a.id);
      },
    }),
  ),
  defineCase({
    name: 'A14 a revoked token gets no principal',
    facet: 'A14/http',
    needs: ['http', 'tokens', 'seed'],
    async run(h, k) {
      const a = await seedUser(h, ALICE);
      const t = await mint(h, k, a);
      assert.strictEqual(await h.tokens.revoke(a, t.token.id, k.ctx()), true);
      const res = await send(h, { ...probe(h, 'GET'), headers: bearer(t.plaintext) });
      // The probe has no policy, so a 401 from the middleware is as good as a null principal.
      assert.ok(res.status !== 200 || (res.body as { principal?: unknown }).principal === null, `status ${res.status}, body ${JSON.stringify(res.body)}`);
    },
  }),
]);
