import { expect } from 'chai';
import { createHash, randomUUID } from 'node:crypto';
import { PASSWORD_HARD_CAP } from '@spinajs/authn/contracts';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { FakeClock } from '@spinajs/authn-testing';
import type { ConfigOverrides, Harness, HttpResponse } from '@spinajs/authn-testing';

import { AUTHN_PROBE_PATH } from '../../v3/probe.js';
import { clearLog, logLines } from '../app.js';
import { ROUTES } from '../behaviour/harness.js';
import { laneEvents, laneTokenProfiles, n8bHarness } from '../behaviour/n8b-harness.js';
import { LaneClient, expectFailureBody, expectRefused, later } from './mfa-enrolment.js';
import { mountedRoutes } from './route-table.js';

export const TOKEN_ROUTES_V3 = ['GET /user/tokens', 'POST /user/tokens', 'DELETE /user/tokens/:uuid', 'POST /user/tokens/:uuid/rotate', 'PATCH /user/tokens/:uuid'];

/** The keys of one token in a list or create answer. */
const ENTRY_KEYS = ['CreatedAt', 'Expired', 'ExpiresAt', 'Kind', 'LastUsedAt', 'LastUsedIp', 'Name', 'Profile', 'Roles', 'Scope', 'Uuid'];

const MINUTE = 60_000;
const DAY = 86_400_000;

const isoIn = (ms: number): string => new Date(Date.now() + ms).toISOString();

/** Tomorrow's date at 24:00, which V8's Date.parse reads as the start of the day after. */
export const endOfTomorrow = (): string => `${isoIn(DAY).slice(0, 10)}T24:00:00Z`;

/** Texts the `iso-date-time` format lets through and no clock has or `new Date()` reads another way. */
export const NOT_AN_INSTANT = ['2999-06-30T23:59:60Z', '2999-06-30 10:00:00Z', '2999-06-30t10:00:00z', '2999-06-30T10:00:00+02', '2999-06-30T10:00:00+24:00'];

const body = <T = Record<string, unknown>>(res: HttpResponse): T => res.body as T;

type Entry = Record<string, unknown> & { Uuid: string; Expired: boolean };

let users = 0;

/** The routes over authn-token's DbTokenService and TokenStrategy, authn-session and N1 (the behaviour harness's app). */
export function tokenRoutesSuite(): void {
  let h: Harness;

  const open = async (config: ConfigOverrides = {}) => {
    h = await n8bHarness({ rule: 'A14', facet: 'A14/http', caseName: 'lane', clock: new FakeClock(), config });
    clearLog();
  };

  afterEach(async () => {
    await h?.dispose?.();
  });

  const user = async () => {
    users++;
    const login = `token-lane-${users}@example.test`;
    const password = `Token-Lane-Pass-${users}`;
    return { ref: await h.seed!.user({ login, password }), login, password };
  };

  const login = async (u: { login: string; password: string }) => {
    const c = new LaneClient(h);
    const res = await c.send(ROUTES.login!(u.login, u.password));
    expect(res.status, JSON.stringify(res.body)).to.eq(200);
    return c;
  };

  const valid = (over: Record<string, unknown> = {}) => ({ name: 'lane token', expiresAt: isoIn(DAY), ...over });
  const create = (c: LaneClient, payload: unknown, headers: Record<string, string> = {}) => c.send({ method: 'POST', path: '/user/tokens', body: payload, headers });
  const list = (c: LaneClient) => c.send({ method: 'GET', path: '/user/tokens' });
  const revoke = (c: LaneClient, uuid: string) => c.send({ method: 'DELETE', path: `/user/tokens/${encodeURIComponent(uuid)}` });
  const rotate = (c: LaneClient, uuid: string, payload: unknown = {}) => c.send({ method: 'POST', path: `/user/tokens/${encodeURIComponent(uuid)}/rotate`, body: payload });
  const patch = (c: LaneClient, uuid: string, payload: unknown) => c.send({ method: 'PATCH', path: `/user/tokens/${encodeURIComponent(uuid)}`, body: payload });

  /** A token of `owner` minted through the service, not the route. */
  const mint = async (owner: IdentityRef, expiresAt = new Date(Date.now() + DAY)) => {
    const t = await h.tokens!.create(owner, { name: 'minted', kind: 'pat', expiresAt }, { now: new Date(), purpose: 'request' });
    if (!t.ok) throw new Error(`token create: ${t.code}`);
    return t;
  };

  /** The probe's answer to a request carrying `plaintext`: the principal, or null when the middleware refused it. */
  const principalOf = async (plaintext: string) => {
    const res = await new LaneClient(h, { authorization: `Bearer ${plaintext}` }).send({ method: 'GET', path: `/${AUTHN_PROBE_PATH}` });
    if (res.status === 401) return null;
    expect(res.status, JSON.stringify(res.body)).to.eq(200);
    return body<{ principal: { id: string; ceiling?: { roles?: string[] } } | null }>(res).principal;
  };

  const tokenEvents = (type: 'token.create' | 'token.revoke' | 'token.rotate' | 'token.update') => laneEvents.filter((e) => e.type === type);
  const stored = async (owner: IdentityRef) => (await h.tokens!.list(owner)).length;

  function expectEntry(entry: unknown): asserts entry is Entry {
    expect(Object.keys(entry as object).sort()).to.deep.eq(ENTRY_KEYS);
    const e = entry as Entry;
    for (const key of ['CreatedAt', 'ExpiresAt']) {
      expect(e[key], key).to.be.a('string').and.to.contain('T');
      expect(Number.isNaN(Date.parse(e[key] as string)), key).to.eq(false);
    }
  }

  function expectBadRequest(res: HttpResponse, error: string): void {
    expect(res.status, JSON.stringify(res.body)).to.eq(400);
    expect(body(res).error).to.eq(error);
    expect(res.headers['cache-control']).to.eq('no-store');
  }

  describe('on a fresh session', () => {
    beforeEach(() => open());

    it('POST /user/tokens answers the plaintext once with no-store, and the token authenticates its owner (LEDGER AccessTokenController 2)', async () => {
      const u = await user();
      const c = await login(u);
      const res = await create(c, valid());
      expect(res.status, JSON.stringify(res.body)).to.eq(200);
      expect(res.headers['cache-control']).to.eq('no-store');
      const { Token, Plaintext } = body<{ Token: unknown; Plaintext: string }>(res);
      expect(Object.keys(body(res)).sort()).to.deep.eq(['Plaintext', 'Token']);
      expect(Plaintext).to.match(/^spt_[A-Za-z0-9_-]{43,}$/);
      expectEntry(Token);
      expect(Token).to.deep.include({ Name: 'lane token', Kind: 'pat', Roles: [], Profile: null, Scope: null, LastUsedAt: null, LastUsedIp: null, Expired: false });
      expect((await principalOf(Plaintext))?.id).to.eq(u.ref.id);
      expect(tokenEvents('token.create').map((e) => e.identity?.id)).to.deep.eq([u.ref.id]);
    });

    it('the plaintext is in the create answer only: not in the list, another answer, a log line or an audit event (A14, SR-08)', async () => {
      const u = await user();
      const c = await login(u);
      const created = await create(c, valid());
      const { Plaintext, Token } = body<{ Plaintext: string; Token: Entry }>(created);
      await list(c);
      await create(c, valid({ name: '' }));
      await revoke(c, randomUUID());
      await principalOf(Plaintext);
      await revoke(c, Token.Uuid);
      await list(c);
      const others = c.answers.filter((r) => r !== created);
      const seen = {
        answers: others.map((r) => `${JSON.stringify(r.body)} ${JSON.stringify(r.headers)} ${r.setCookie.join(' ')}`).join('\n'),
        logs: logLines().join('\n'),
        laneEvents: JSON.stringify(laneEvents),
        events: JSON.stringify(h.events!.all()),
      };
      expect(tokenEvents('token.create'), 'authn-token audited the creation').to.have.length(1);
      const secrets = { plaintext: Plaintext, suffix: Plaintext.slice('spt_'.length), hash: createHash('sha256').update(Plaintext).digest('hex') };
      for (const [where, text] of Object.entries(seen)) {
        for (const [name, value] of Object.entries(secrets)) {
          // orm-driver-sqlite logs SQL bindings at trace level, the stored hash among them (open item for the orm owner).
          if (where === 'logs' && name === 'hash') continue;
          expect(text, `${name} in ${where}`).to.not.include(value);
        }
      }
    });

    it('GET /user/tokens lists the own live and expired tokens with no-store, never a revoked or a foreign one', async () => {
      const u = await user();
      const bob = await user();
      const c = await login(u);
      const soon = await mint(u.ref, new Date(Date.now() + 10 * MINUTE));
      const viaRoute = body<{ Token: Entry }>(await create(c, valid({ name: 'via route' }))).Token;
      const revoked = await mint(u.ref);
      await h.tokens!.revoke(u.ref, revoked.record.id, { now: new Date(), purpose: 'request' });
      const foreign = await mint(bob.ref);
      const res = await later(601, () => list(c));
      expect(res.status, JSON.stringify(res.body)).to.eq(200);
      expect(res.headers['cache-control']).to.eq('no-store');
      const entries = body<unknown[]>(res);
      expect(entries, 'a bare array').to.be.an('array').with.length(2);
      for (const e of entries) expectEntry(e);
      const byId = new Map((entries as Entry[]).map((e) => [e.Uuid, e]));
      expect([...byId.keys()]).to.have.members([soon.record.id, viaRoute.Uuid]);
      expect(byId.get(soon.record.id)!.Expired).to.eq(true);
      expect(byId.get(viaRoute.Uuid)).to.deep.eq({ ...viaRoute, Expired: false });
      expect(JSON.stringify(entries)).to.not.include(foreign.record.id).and.to.not.include(revoked.record.id);
    });

    it('SR-08 token without expiry refused', async () => {
      const u = await user();
      const c = await login(u);
      const withoutExpiry = { name: 'lane token' };
      expectBadRequest(await create(c, withoutExpiry), 'invalid_expiry');
      for (const expiresAt of [null, '', 'next week', Date.now() + DAY, '2026-13-01T00:00:00Z', endOfTomorrow(), isoIn(-MINUTE), 'x'.repeat(65)]) expectBadRequest(await create(c, valid({ expiresAt })), 'invalid_expiry');
      expect(await stored(u.ref)).to.eq(0);
      expect(tokenEvents('token.create')).to.deep.eq([]);
    });

    it('a malformed or over-long field answers 400 with a stable code and mints nothing', async () => {
      const u = await user();
      const c = await login(u);
      const rows: [string, Record<string, unknown>][] = [
        ['invalid_name', { name: undefined }],
        ['invalid_name', { name: '' }],
        ['invalid_name', { name: '   ' }],
        ['invalid_name', { name: 42 }],
        ['invalid_name', { name: 'n'.repeat(129) }],
        ['invalid_roles', { roles: 'user' }],
        ['invalid_roles', { roles: [42] }],
        ['invalid_roles', { roles: ['r'.repeat(129)] }],
        ['invalid_roles', { roles: Array.from({ length: 65 }, (_, i) => `role${i}`) }],
        ['invalid_profile', { profile: '' }],
        ['invalid_profile', { profile: 42 }],
        ['invalid_profile', { profile: 'p'.repeat(129) }],
        ['invalid_kind', { kind: 'admin' }],
        ['invalid_kind', { kind: 42 }],
        ['invalid_scope', { scope: 'all' }],
        ['invalid_scope', { scope: [] }],
        ['invalid_scope', { scope: { roles: ['admin'] } }],
        ['invalid_scope', { scope: { permissions: 'doc.read' } }],
        ['invalid_scope', { scope: { permissions: ['p'.repeat(257)] } }],
        ['invalid_scope', { scope: { resources: [{ id: 'x' }] } }],
        ['invalid_scope', { scope: { agent: 'yes' } }],
      ];
      for (const [error, over] of rows) expectBadRequest(await create(c, valid(over)), error);
      expectBadRequest(await create(c, ['not', 'an', 'object']), 'invalid_name');
      expect(await stored(u.ref)).to.eq(0);
      expect(tokenEvents('token.create')).to.deep.eq([]);
    });

    it('an unknown field answers 400 invalid_field and a reauthPassword that is no string the login failure body (D5, D6)', async () => {
      const u = await user();
      const c = await login(u);
      expectBadRequest(await create(c, valid({ owner: 'someone-else' })), 'invalid_field');
      expectBadRequest(await create(c, valid({ options: {} })), 'invalid_field');
      expectFailureBody(await create(c, valid({ reauthPassword: 42 })));
      expectBadRequest(await rotate(c, 'any-id', { graceSeconds: '60' }), 'invalid_grace');
      expect(await stored(u.ref)).to.eq(0);
    });

    it('a role the owner does not hold answers 400 invalid_scope; a held one becomes the ceiling (LEDGER AccessTokenController 4)', async () => {
      const u = await user();
      const c = await login(u);
      expectBadRequest(await create(c, valid({ roles: ['editor'] })), 'invalid_scope');
      expect(await stored(u.ref)).to.eq(0);
      await h.roles!.grant(u.ref, [{ role: 'editor', requirePassword: false }]);
      const res = await create(c, valid({ roles: ['editor'] }));
      expect(res.status, JSON.stringify(res.body)).to.eq(200);
      const { Token, Plaintext } = body<{ Token: Entry; Plaintext: string }>(res);
      expect(Token.Roles).to.deep.eq(['editor']);
      expect((await principalOf(Plaintext))?.ceiling?.roles).to.deep.eq(['editor']);
    });

    it('a profile must be one the profile policy offers (LEDGER AccessTokenController roles 12, 13, 16)', async () => {
      const u = await user();
      const c = await login(u);
      expectBadRequest(await create(c, valid({ profile: 'editor' })), 'invalid_scope');
      laneTokenProfiles(['editor']);
      const res = await create(c, valid({ profile: 'editor' }));
      expect(res.status, JSON.stringify(res.body)).to.eq(200);
      expect(body<{ Token: Entry }>(res).Token.Profile).to.eq('editor');
      expect(body<Entry[]>(await list(c)).map((e) => e.Profile)).to.deep.eq(['editor']);
    });

    it('an agent token takes a scope and no roles, and expires within authn.token.agentMaxTtlMinutes', async () => {
      const u = await user();
      await h.roles!.grant(u.ref, [{ role: 'user', requirePassword: false }]);
      const c = await login(u);
      const scope = { agent: true, permissions: ['doc.read'], resources: [{ type: 'project', id: 'p1' }] };
      expectBadRequest(await create(c, valid({ kind: 'agent', scope, roles: ['user'] })), 'invalid_scope');
      expectBadRequest(await create(c, valid({ kind: 'agent', scope, expiresAt: isoIn(2 * DAY) })), 'invalid_expiry');
      expectBadRequest(await create(c, valid({ kind: 'pat', scope })), 'invalid_scope');
      const res = await create(c, valid({ kind: 'agent', scope, expiresAt: isoIn(60 * MINUTE) }));
      expect(res.status, JSON.stringify(res.body)).to.eq(200);
      expect(body<{ Token: Entry }>(res).Token).to.deep.include({ Kind: 'agent', Roles: [], Scope: scope });
    });

    it('DELETE /user/tokens/:uuid revokes the own token: its next request gets no principal and it leaves the list (A14)', async () => {
      const u = await user();
      const c = await login(u);
      const { Token, Plaintext } = body<{ Token: Entry; Plaintext: string }>(await create(c, valid()));
      expect((await principalOf(Plaintext))?.id).to.eq(u.ref.id);
      const res = await revoke(c, Token.Uuid);
      expect(res.status, JSON.stringify(res.body)).to.eq(200);
      expect(res.body ?? null).to.eq(null);
      expect(res.headers['cache-control']).to.eq('no-store');
      expect(await principalOf(Plaintext)).to.eq(null);
      expect(body<Entry[]>(await list(c))).to.deep.eq([]);
      expectRefused(await revoke(c, Token.Uuid), 404, 'token_not_found');
      expect(tokenEvents('token.revoke').map((e) => e.identity?.id)).to.deep.eq([u.ref.id]);
    });

    it('a foreign, an unknown and a malformed uuid answer one 404 and revoke nothing (LEDGER AccessTokenController 5)', async () => {
      const alice = await user();
      const bob = await user();
      const c = await login(alice);
      const bobs = await mint(bob.ref);
      const answers = [await revoke(c, bobs.record.id), await revoke(c, randomUUID()), await revoke(c, 'x'.repeat(65))];
      for (const res of answers) {
        expectRefused(res, 404, 'token_not_found');
        expect(res.body).to.deep.eq(answers[0].body);
      }
      expect((await principalOf(bobs.plaintext))?.id).to.eq(bob.ref.id);
      expect(tokenEvents('token.revoke')).to.deep.eq([]);
    });

    it('the five routes are mounted once', async () => {
      const routes = await mountedRoutes();
      for (const route of TOKEN_ROUTES_V3)
        expect(
          routes.filter((r) => r === route),
          route,
        ).to.have.length(1);
    });
  });

  describe('under authn.token.maxTtlDays 7', () => {
    beforeEach(() => open({ authn: { token: { maxTtlDays: 7 } } }));

    it('ExpiresAt is the ISO instant asked for, within maxTtlDays; beyond it 400 invalid_expiry (LEDGER AccessTokenController 3)', async () => {
      const u = await user();
      const c = await login(u);
      expectBadRequest(await create(c, valid({ expiresAt: isoIn(7 * DAY + MINUTE) })), 'invalid_expiry');
      expect(await stored(u.ref)).to.eq(0);
      const asked = isoIn(7 * DAY - MINUTE);
      const res = await create(c, valid({ expiresAt: asked }));
      expect(res.status, JSON.stringify(res.body)).to.eq(200);
      const seconds = (iso: unknown) => Math.floor(Date.parse(iso as string) / 1000);
      expect(seconds(body<{ Token: Entry }>(res).Token.ExpiresAt)).to.eq(seconds(asked));
      expect(body<Entry[]>(await list(c)).map((e) => seconds(e.ExpiresAt))).to.deep.eq([seconds(asked)]);
    });
  });

  describe('fresh authentication (A13)', () => {
    beforeEach(() => open());

    it('SR-08 minting a token needs fresh auth', async () => {
      const u = await user();
      const c = await login(u);
      await later(301, async () => {
        expectRefused(await create(c, valid()), 403, 'fresh_auth_required');
        expectFailureBody(await create(c, valid({ reauthPassword: 'Not-The-Pass-1' })));
        expect(body<unknown[]>(await list(c))).to.deep.eq([]);
      });
      expect(await stored(u.ref)).to.eq(0);
      expect(tokenEvents('token.create')).to.deep.eq([]);
      expect(
        h
          .events!.all()
          .filter((e) => e.type === 'reauth')
          .map((e) => e.outcome),
      ).to.deep.eq(['failure']);
    });

    it('a stale session mints with the right reauthPassword, for that request only; the password reaches no log line', async () => {
      const u = await user();
      const c = await login(u);
      await later(301, async () => {
        const res = await create(c, valid({ reauthPassword: u.password }));
        expect(res.status, JSON.stringify(res.body)).to.eq(200);
        expectRefused(await create(c, valid()), 403, 'fresh_auth_required');
      });
      expect(
        h
          .events!.all()
          .filter((e) => e.type === 'reauth')
          .map((e) => e.outcome),
      ).to.deep.eq(['success']);
      expect(await stored(u.ref)).to.eq(1);
      expect(logLines().join('\n')).to.not.include(u.password);
    });

    it('listing and revoking need no fresh auth', async () => {
      const u = await user();
      const c = await login(u);
      const t = await mint(u.ref);
      await later(301, async () => {
        expect((await list(c)).status).to.eq(200);
        expect((await revoke(c, t.record.id)).status).to.eq(200);
      });
      expect(await stored(u.ref)).to.eq(0);
    });

    it('SR-20 a throttled re-authentication on POST /user/tokens answers the login failure body without Retry-After, also to the right password', async () => {
      const u = await user();
      const c = await login(u);
      const blocks = () => h.events!.all().filter((e) => e.type === 'throttle.block').length;
      await later(331, async () => {
        for (let i = 0; i < 10 && blocks() === 0; i++) expectFailureBody(await create(c, valid({ reauthPassword: 'Not-The-Pass-1' })));
        expect(blocks(), 'the reauth throttle blocked').to.eq(1);
        expectFailureBody(await create(c, valid({ reauthPassword: u.password })));
      });
      expect(h.events!.all().filter((e) => e.type === 'reauth' && e.outcome === 'success')).to.deep.eq([]);
      expect(await stored(u.ref)).to.eq(0);
    });

    it('a reauthPassword over the cap answers the login failure body and verifies nothing', async () => {
      const u = await user();
      const c = await login(u);
      expectFailureBody(await later(301, () => create(c, valid({ reauthPassword: 'x'.repeat(PASSWORD_HARD_CAP + 1) }))));
      expect(
        h
          .events!.all()
          .filter((e) => e.type === 'reauth')
          .map((e) => e.reason),
      ).to.deep.eq(['password_too_long']);
      expect(await stored(u.ref)).to.eq(0);
    });
  });

  describe('rotate and update', () => {
    beforeEach(() => open());

    it('POST /user/tokens/:uuid/rotate answers the entry and a new plaintext once; the old plaintext stops at once', async () => {
      const u = await user();
      const c = await login(u);
      const { Token, Plaintext } = body<{ Token: Entry; Plaintext: string }>(await create(c, valid()));
      expect((await principalOf(Plaintext))?.id).to.eq(u.ref.id);

      const res = await rotate(c, Token.Uuid);
      expect(res.status, JSON.stringify(res.body)).to.eq(200);
      expect(res.headers['cache-control']).to.eq('no-store');
      const rotated = body<{ Token: Entry; Plaintext: string }>(res);
      expect(Object.keys(rotated).sort()).to.deep.eq(['Plaintext', 'Token']);
      expect(rotated.Plaintext).to.match(/^spt_[A-Za-z0-9_-]{43,}$/).and.not.eq(Plaintext);
      expect(rotated.Token).to.deep.include({ Uuid: Token.Uuid, Name: Token.Name, Kind: Token.Kind, Roles: Token.Roles, CreatedAt: Token.CreatedAt, ExpiresAt: Token.ExpiresAt });

      expect(await principalOf(Plaintext)).to.eq(null);
      expect((await principalOf(rotated.Plaintext))?.id).to.eq(u.ref.id);
      expect(body<Entry[]>(await list(c)).map((e) => e.Uuid)).to.deep.eq([Token.Uuid]);
      expect(tokenEvents('token.rotate').map((e) => e.identity?.id)).to.deep.eq([u.ref.id]);
      expect(JSON.stringify(c.answers.filter((a) => a !== res).map((a) => a.body))).to.not.include(rotated.Plaintext);
    });

    // http.trustProxy stays off, so req.ip is the address of the proxy here.
    it('behind a proxy only authn trusts, a rotation is audited with the address of the client', async () => {
      await h.dispose!();
      await open({ authn: { http: { trustProxy: 1 } } });
      const u = await user();
      const c = new LaneClient(h, { 'x-forwarded-for': '203.0.113.7' });
      expect((await c.send(ROUTES.login!(u.login, u.password))).status).to.eq(200);
      const { Token } = body<{ Token: Entry }>(await create(c, valid()));
      expect((await rotate(c, Token.Uuid)).status).to.eq(200);
      expect(tokenEvents('token.rotate').map((e) => e.ip)).to.deep.eq(['203.0.113.7']);
    });

    it('a rotation without a body and one with graceSeconds 0 give no grace', async () => {
      const u = await user();
      const c = await login(u);
      for (const payload of [undefined, { graceSeconds: 0 }]) {
        const { Token, Plaintext } = body<{ Token: Entry; Plaintext: string }>(await create(c, valid()));
        const res = await c.send({ method: 'POST', path: `/user/tokens/${Token.Uuid}/rotate`, body: payload });
        expect(res.status, JSON.stringify(res.body)).to.eq(200);
        expect(await principalOf(Plaintext), JSON.stringify(payload)).to.eq(null);
      }
    });

    it('graceSeconds keeps the old plaintext working for that long; a malformed one answers 400 invalid_grace', async () => {
      const u = await user();
      const c = await login(u);
      const { Token, Plaintext } = body<{ Token: Entry; Plaintext: string }>(await create(c, valid()));

      for (const graceSeconds of [-1, 1.5, '60', null, true, [], {}, 604_801]) expectBadRequest(await rotate(c, Token.Uuid, { graceSeconds }), 'invalid_grace');
      expect((await principalOf(Plaintext))?.id, 'refused rotations changed nothing').to.eq(u.ref.id);

      const res = await rotate(c, Token.Uuid, { graceSeconds: 604_800 });
      expect(res.status, JSON.stringify(res.body)).to.eq(200);
      expect((await principalOf(Plaintext))?.id, 'in grace').to.eq(u.ref.id);
      expect((await principalOf(body<{ Plaintext: string }>(res).Plaintext))?.id).to.eq(u.ref.id);
    });

    it('rotating needs fresh auth, with reauthPassword for that request only; updating and listing do not', async () => {
      const u = await user();
      const c = await login(u);
      const { Token } = body<{ Token: Entry }>(await create(c, valid()));
      await later(301, async () => {
        expectRefused(await rotate(c, Token.Uuid), 403, 'fresh_auth_required');
        expectFailureBody(await rotate(c, Token.Uuid, { reauthPassword: 'Not-The-Pass-1' }));
        expect((await patch(c, Token.Uuid, { name: 'renamed' })).status).to.eq(200);
        expect((await rotate(c, Token.Uuid, { graceSeconds: 5, reauthPassword: u.password })).status).to.eq(200);
        expectRefused(await rotate(c, Token.Uuid), 403, 'fresh_auth_required');
      });
      expect(tokenEvents('token.rotate')).to.have.length(1);
      expect(logLines().join('\n')).to.not.include(u.password);
    });

    it('a malformed uuid or a refused body costs a stale session with a wrong password no attempt', async () => {
      const c = await login(await user());
      const { Token } = body<{ Token: Entry }>(await create(c, valid()));
      const wrong = { reauthPassword: 'Not-The-Pass-1' };
      await later(301, async () => {
        expectRefused(await rotate(c, 'x'.repeat(65), wrong), 404, 'token_not_found');
        expectBadRequest(await rotate(c, Token.Uuid, { ...wrong, graceSeconds: -1 }), 'invalid_grace');
        for (const expiresAt of NOT_AN_INSTANT) expectBadRequest(await create(c, valid({ ...wrong, expiresAt })), 'invalid_expiry');
      });
      expect(h.events!.all().filter((e) => e.type === 'reauth')).to.deep.eq([]);
    });

    it('a policy, an argument and the action refuse with one body: a problem document with the code in error', async () => {
      const c = await login(await user());
      const refusals = [await rotate(new LaneClient(h), randomUUID()), await rotate(c, randomUUID(), { graceSeconds: -1 }), await rotate(c, randomUUID())];
      expect(refusals.map((res) => [res.status, body(res).error])).to.deep.eq([
        [401, 'unauthenticated'],
        [400, 'invalid_grace'],
        [404, 'token_not_found'],
      ]);
      for (const res of refusals) expect(body(res)).to.have.all.keys('type', 'title', 'status', 'detail', 'instance', 'error');
    });

    it('a foreign, an unknown and a malformed uuid answer one 404 on both routes and change nothing', async () => {
      const alice = await user();
      const bob = await user();
      const c = await login(alice);
      const bobs = await mint(bob.ref);
      const answers = [
        await rotate(c, bobs.record.id),
        await rotate(c, randomUUID()),
        await rotate(c, 'x'.repeat(65)),
        await patch(c, bobs.record.id, { name: 'taken' }),
        await patch(c, randomUUID(), { name: 'taken' }),
        await patch(c, 'x'.repeat(65), { name: 'taken' }),
      ];
      for (const res of answers) {
        expectRefused(res, 404, 'token_not_found');
        // `instance` is the path of the route as declared.
        expect({ ...body(res), instance: '' }).to.deep.eq({ ...body(answers[0]), instance: '' });
      }
      expect((await principalOf(bobs.plaintext))?.id).to.eq(bob.ref.id);
      expect(tokenEvents('token.rotate')).to.deep.eq([]);
      expect(tokenEvents('token.update')).to.deep.eq([]);
    });

    it('PATCH /user/tokens/:uuid narrows roles and expiry at once, and only narrows', async () => {
      const u = await user();
      await h.roles!.grant(u.ref, [
        { role: 'editor', requirePassword: false },
        { role: 'viewer', requirePassword: false },
      ]);
      const c = await login(u);
      const { Token, Plaintext } = body<{ Token: Entry; Plaintext: string }>(await create(c, valid({ roles: ['editor', 'viewer'] })));
      expect((await principalOf(Plaintext))?.ceiling?.roles).to.have.members(['editor', 'viewer']);

      const shorter = isoIn(10 * MINUTE);
      const res = await patch(c, Token.Uuid, { name: 'renamed', roles: ['viewer'], expiresAt: shorter });
      expect(res.status, JSON.stringify(res.body)).to.eq(200);
      expect(res.headers['cache-control']).to.eq('no-store');
      const updated = body<{ Token: Entry }>(res).Token;
      expectEntry(updated);
      expect(updated).to.deep.include({ Uuid: Token.Uuid, Name: 'renamed', Roles: ['viewer'] });
      expect((await principalOf(Plaintext))?.ceiling?.roles, 'a cached validation sees it').to.deep.eq(['viewer']);
      expect(body<Entry[]>(await list(c)).map((e) => [e.Uuid, e.Name, e.Roles])).to.deep.eq([[Token.Uuid, 'renamed', ['viewer']]]);
      expect(tokenEvents('token.update').map((e) => e.identity?.id)).to.deep.eq([u.ref.id]);

      expectBadRequest(await patch(c, Token.Uuid, { roles: ['viewer', 'editor'] }), 'invalid_scope');
      expectBadRequest(await patch(c, Token.Uuid, { expiresAt: isoIn(2 * DAY) }), 'invalid_expiry');
      expectBadRequest(await patch(c, Token.Uuid, { expiresAt: isoIn(-MINUTE) }), 'invalid_expiry');
      expect((await principalOf(Plaintext))?.ceiling?.roles).to.deep.eq(['viewer']);
    });

    it('PATCH changes the fields the body has and no other; an empty body and none change nothing', async () => {
      const u = await user();
      await h.roles!.grant(u.ref, [{ role: 'editor', requirePassword: false }]);
      const c = await login(u);
      const { Token } = body<{ Token: Entry }>(await create(c, valid({ roles: ['editor'] })));
      expect(body<{ Token: Entry }>(await patch(c, Token.Uuid, { name: 'only a name' })).Token).to.deep.eq({ ...Token, Name: 'only a name' });
      for (const payload of [undefined, {}]) {
        const res = await patch(c, Token.Uuid, payload);
        expect(res.status, JSON.stringify(res.body)).to.eq(200);
        expect(body<{ Token: Entry }>(res).Token).to.deep.eq({ ...Token, Name: 'only a name' });
      }
    });

    it('PATCH reads an expiresAt with an offset or a fraction as the instant it names', async () => {
      const u = await user();
      const c = await login(u);
      const { Token } = body<{ Token: Entry }>(await create(c, valid()));
      for (const [ms, offsetMs, written] of [
        [30 * MINUTE, -210 * MINUTE, '-03:30'],
        [20 * MINUTE, 120 * MINUTE, '.5+02:00'],
        [10 * MINUTE, 0, '.123456789Z'],
      ] as const) {
        const to = isoIn(ms).slice(0, 19);
        const expiresAt = `${new Date(Date.parse(`${to}Z`) + offsetMs).toISOString().slice(0, 19)}${written}`;
        const res = await patch(c, Token.Uuid, { expiresAt });
        expect(res.status, `${expiresAt} ${JSON.stringify(res.body)}`).to.eq(200);
        expect(body<{ Token: Entry }>(res).Token.ExpiresAt, expiresAt).to.eq(`${to}.000Z`);
      }
    });

    it('PATCH answers 400 with a stable code for a malformed field and for a key that could widen or retarget a token, and changes nothing', async () => {
      const u = await user();
      const c = await login(u);
      // Expires after endOfTomorrow(), or the service would refuse that one as no narrowing.
      const { Token } = body<{ Token: Entry }>(await create(c, valid({ expiresAt: isoIn(3 * DAY) })));
      const rows: [string, Record<string, unknown>][] = [
        ['invalid_name', { name: '' }],
        ['invalid_name', { name: '   ' }],
        ['invalid_name', { name: 42 }],
        ['invalid_name', { name: 'n'.repeat(129) }],
        ['invalid_roles', { roles: 'viewer' }],
        ['invalid_roles', { roles: [] }],
        ['invalid_roles', { roles: [42] }],
        ['invalid_roles', { roles: ['r'.repeat(129)] }],
        ['invalid_roles', { roles: Array.from({ length: 65 }, (_, i) => `role${i}`) }],
        ['invalid_expiry', { expiresAt: null }],
        ['invalid_expiry', { expiresAt: 'next week' }],
        ['invalid_expiry', { expiresAt: Date.now() }],
        ['invalid_expiry', { expiresAt: '2026-02-30T00:00:00Z' }],
        ...[...NOT_AN_INSTANT, endOfTomorrow(), '2999-02-29T00:00:00Z', '2999-06-30T23:60:00Z', '2999-06-30T10:00:00+05:60', '2999-06-30T10:00:00', '2999-06-30T10:00Z', '2999-06-30T10:00:00.1234567890Z'].map((expiresAt): [string, Record<string, unknown>] => ['invalid_expiry', { expiresAt }]),
        ['invalid_field', { kind: 'agent' }],
        ['invalid_field', { profile: 'admin' }],
        ['invalid_field', { scope: { agent: true } }],
        ['invalid_field', { Token: 'x' }],
        ['invalid_field', { name: 'ok', user_id: 9 }],
        ['invalid_field', { reauthPassword: 'x' }],
        ['invalid_field', { change: {} }],
      ];
      for (const [error, payload] of rows) expectBadRequest(await patch(c, Token.Uuid, payload), error);
      expect(body<Entry[]>(await list(c))).to.deep.eq([Token]);
      expect(tokenEvents('token.update')).to.deep.eq([]);
    });
  });

  describe('callers that may not manage tokens', () => {
    beforeEach(() => open());

    it('anonymous callers and pending sessions answer 401 on every route (A09)', async () => {
      const u = await user();
      const t = await mint(u.ref);
      const anonymous = new LaneClient(h);
      for (const res of [await list(anonymous), await create(anonymous, valid()), await revoke(anonymous, t.record.id), await rotate(anonymous, t.record.id), await patch(anonymous, t.record.id, { name: 'x' })]) expectRefused(res, 401, 'unauthenticated');
      await h.mfa!.enrol(u.ref);
      const pending = await login(u);
      expect(pending.cookie, 'a pending session').to.be.a('string');
      for (const res of [await list(pending), await create(pending, valid()), await revoke(pending, t.record.id), await rotate(pending, t.record.id), await patch(pending, t.record.id, { name: 'x' })]) expectRefused(res, 401, 'unauthenticated');
      expect(await stored(u.ref)).to.eq(1);
      expect(tokenEvents('token.revoke')).to.deep.eq([]);
    });

    it('a token principal is refused 403 session_required on every route and changes nothing (LEDGER AccessTokenController 8, 11)', async () => {
      const u = await user();
      const t = await mint(u.ref);
      const before = tokenEvents('token.create').length;
      const c = new LaneClient(h, { authorization: `Bearer ${t.plaintext}` });
      for (const res of [await list(c), await create(c, valid()), await revoke(c, t.record.id), await rotate(c, t.record.id), await patch(c, t.record.id, { name: 'x' })]) expectRefused(res, 403, 'session_required');
      expect(tokenEvents('token.create')).to.have.length(before);
      expect(await stored(u.ref)).to.eq(1);
      expect((await principalOf(t.plaintext))?.id).to.eq(u.ref.id);
    });

    it('an impersonated session is refused 403 impersonating on every route: a token minted there would outlive the impersonation (LEDGER AccessTokenController 9)', async () => {
      await h.guard!.allowAll();
      const admin = await user();
      const target = await user();
      const targets = await mint(target.ref);
      await h.mfa!.enrol(admin.ref);
      const c = await login(admin);
      await later(30, async () => expect((await c.send(ROUTES.mfaVerify!(await h.mfa!.code(admin.ref)))).status).to.eq(200));
      const started = await c.send(ROUTES.impersonateStart!(target.ref, admin.password));
      expect(started.status, JSON.stringify(started.body)).to.eq(200);
      for (const res of [await list(c), await create(c, valid()), await revoke(c, targets.record.id), await rotate(c, targets.record.id), await patch(c, targets.record.id, { name: 'x' })]) expectRefused(res, 403, 'impersonating');
      expect(await stored(target.ref)).to.eq(1);
      expect(await stored(admin.ref)).to.eq(0);
      expect(tokenEvents('token.revoke')).to.deep.eq([]);
    });

    it('a cookie POST from a foreign origin is refused before the route (A22)', async () => {
      const u = await user();
      const c = await login(u);
      const res = await create(c, valid(), { origin: 'https://evil.example' });
      expect(res.status).to.eq(403);
      expect(await stored(u.ref)).to.eq(0);
    });
  });
}
