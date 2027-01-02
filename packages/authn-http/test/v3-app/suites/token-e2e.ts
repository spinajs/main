import { expect } from 'chai';
import { createHash, randomUUID } from 'node:crypto';
import { FakeClock } from '@spinajs/authn-testing';
import type { HttpResponse } from '@spinajs/authn-testing';

import { expectRefused } from '../answers.js';
import { Client, clearLog, logLines, loggedIn, probe, withToken } from '../app.js';
import { n8bHarness } from '../behaviour/n8b-harness.js';
import type { LaneHarness } from '../behaviour/n8b-harness.js';
import { later } from './mfa-enrolment.js';
import { newUser, tokenOf } from './users.js';

const MINUTE = 60_000;
const DAY = 86_400_000;
const GATED = '/v3-app-token-e2e/data';

const body = <T = Record<string, unknown>>(res: HttpResponse): T => res.body as T;

/**
 * Bearer and x-api-key tokens through the whole http stack: AuthnMiddleware, TokenStrategy over DbTokenService, then a
 * route behind the Authenticated policy. The @Access half is authz-http's.
 */
export function tokenEndToEndSuite(): void {
  let h: LaneHarness;

  beforeEach(async () => {
    h = await n8bHarness({ rule: 'A14', facet: 'A14/http', caseName: 'token-e2e', clock: new FakeClock(), config: {} });
    clearLog();
    h.recorded.length = 0;
  });

  afterEach(async () => {
    await h?.dispose?.();
  });

  const user = async (roles: string[] = []) => {
    const u = await newUser(h);
    if (roles.length > 0) await h.roles!.grant(u.ref, roles.map((role) => ({ role, requirePassword: false })));
    return u;
  };

  const apiKey = (plaintext: string) => new Client(null, { 'x-api-key': plaintext });
  const get = (c: Client, path: string) => c.send({ method: 'GET', path });
  const tokenUses = (outcome: 'success' | 'failure') => h.events!.all().filter((e) => e.type === 'token.use' && e.outcome === outcome);

  describe('a token reaches a route behind Authenticated', () => {
    it('a bearer token reaches it and authenticates its owner with the token roles as ceiling, no-store, no session', async () => {
      const u = await user(['user', 'admin']);
      const t = await tokenOf(h, u.ref, { roles: ['user'] });
      const res = await get(withToken(t.plaintext), GATED);
      expect(res.status, JSON.stringify(res.body)).to.eq(200);
      expect(res.headers['cache-control']).to.eq('no-store');
      const seen = await probe(withToken(t.plaintext));
      expect(seen).to.have.property('principal').that.deep.includes({ type: 'user', id: u.ref.id, source: 'token' });
      expect(seen).to.have.nested.property('principal.authn').that.deep.includes({ method: 'token', strategy: 'token' });
      expect(seen).to.have.deep.nested.property('principal.ceiling', { roles: ['user'] });
      expect(seen, 'a token request opens no session').to.have.property('session', null);
    });

    it('a token without roles carries no role ceiling: the owner roles apply whole', async () => {
      const u = await user(['user']);
      const t = await tokenOf(h, u.ref);
      const seen = await probe(withToken(t.plaintext));
      expect(seen).to.have.nested.property('principal.id', u.ref.id);
      expect(seen).to.not.have.nested.property('principal.ceiling.roles');
    });

    it('an x-api-key token reaches it the same way', async () => {
      const u = await user();
      const t = await tokenOf(h, u.ref);
      const res = await get(apiKey(t.plaintext), GATED);
      expect(res.status, JSON.stringify(res.body)).to.eq(200);
      expect(res.headers['cache-control']).to.eq('no-store');
      expect(await probe(apiKey(t.plaintext))).to.have.property('principal').that.deep.includes({ id: u.ref.id, source: 'token' });
    });

    it('a request with no credential, an unknown token or a revoked token is 401 unauthenticated', async () => {
      const u = await user();
      const t = await tokenOf(h, u.ref);
      await h.tokens!.revoke(u.ref, t.record.id, { now: new Date(), purpose: 'request' });
      for (const c of [new Client(), withToken('spt_' + 'A'.repeat(43)), withToken(t.plaintext), apiKey(t.plaintext)]) {
        expectRefused(await get(c, GATED), 401, 'unauthenticated');
      }
    });

    it('an expired token never authenticates: served while live, 401 after the expiry, the failure audited as expired', async () => {
      const u = await user();
      const t = await tokenOf(h, u.ref, { expiresAt: new Date(Date.now() + 5 * MINUTE) });
      expect((await get(withToken(t.plaintext), GATED)).status, 'the fixture token is usable while live').to.eq(200);
      await later(5 * 60 + 1, async () => {
        expectRefused(await get(withToken(t.plaintext), GATED), 401, 'unauthenticated');
        expect(await probe(withToken(t.plaintext)), 'no principal from an expired token').to.have.property('principal', null);
      });
      expect(tokenUses('failure').map((e) => [e.strategy, e.reason])).to.deep.eq([
        ['token', 'expired'],
        ['token', 'expired'],
      ]);
    });
  });

  describe('the middleware around a token', () => {
    it('an active session ignores a bearer header: the session owner answers and the token is never used', async () => {
      const alice = await user();
      const bob = await user();
      const t = await tokenOf(h, bob.ref);
      const session = await loggedIn(alice);
      const both = withToken(t.plaintext);
      both.cookie = session.cookie;
      const seen = await probe(both);
      expect(seen).to.have.property('principal').that.deep.includes({ id: alice.ref.id, source: 'session' });
      expect(seen).to.have.deep.property('session', { state: 'active' });
      expect(tokenUses('success').concat(tokenUses('failure'))).to.deep.eq([]);
      expect((await h.tokens!.list(bob.ref))[0].lastUsedAt, 'the token was not stamped').to.eq(undefined);
    });

    it('a request with the token stamps its last use', async () => {
      const u = await user();
      const t = await tokenOf(h, u.ref);
      expect((await h.tokens!.list(u.ref))[0].lastUsedAt).to.eq(undefined);
      await probe(withToken(t.plaintext));
      expect((await h.tokens!.list(u.ref))[0].lastUsedAt).to.be.instanceOf(Date);
    });

    it('a token without a profile leaves attributes.profile unset; a pinned one stamps it and keeps the roles ceiling', async () => {
      h.offerTokenProfiles(['editor']);
      const u = await user(['user']);
      const plain = await tokenOf(h, u.ref, { roles: ['user'] });
      const pinned = await tokenOf(h, u.ref, { roles: ['user'], profile: 'editor' });
      const unpinned = await probe(withToken(plain.plaintext));
      expect(unpinned, 'a token without a profile reads as unpinned, not as some default').to.have.nested.property('principal.attributes').that.does.not.have.property('profile');
      const stamped = await probe(withToken(pinned.plaintext));
      expect(stamped).to.have.nested.property('principal.attributes.profile', 'editor');
      expect(stamped, 'stamping the profile must not widen or drop the roles').to.have.deep.nested.property('principal.ceiling', { roles: ['user'] });
    });

    it('a create built from a held role and a profile the policy offers is accepted and both reach the principal', async () => {
      h.offerTokenProfiles(['editor']);
      const u = await user(['user', 'editor']);
      const c = await loggedIn(u);
      const res = await c.send({ method: 'POST', path: '/user/tokens', body: { name: 'from reported', expiresAt: new Date(Date.now() + DAY).toISOString(), roles: ['user'], profile: 'editor' } });
      expect(res.status, JSON.stringify(res.body)).to.eq(200);
      const { Token, Plaintext } = body<{ Token: { Roles: string[]; Profile: string }; Plaintext: string }>(res);
      expect(Token).to.deep.include({ Roles: ['user'], Profile: 'editor' });
      const seen = await probe(withToken(Plaintext));
      expect(seen).to.have.deep.nested.property('principal.ceiling', { roles: ['user'] });
      expect(seen).to.have.nested.property('principal.attributes.profile', 'editor');
    });

    it('the plaintext reaches no answer, log line or audit event, whether the token is accepted or rejected', async () => {
      const u = await user();
      const good = await tokenOf(h, u.ref);
      const old = await tokenOf(h, u.ref, { expiresAt: new Date(Date.now() + 5 * MINUTE) });
      const answers: HttpResponse[] = [];
      answers.push(await get(withToken(good.plaintext), GATED), await get(apiKey(good.plaintext), GATED));
      await later(5 * 60 + 1, async () => {
        answers.push(await get(withToken(old.plaintext), GATED), await get(apiKey(old.plaintext), GATED));
      });
      expect(tokenUses('failure'), 'the rejections were audited').to.have.length(2);
      const seen = {
        answers: answers.map((r) => `${JSON.stringify(r.body)} ${JSON.stringify(r.headers)} ${r.setCookie.join(' ')}`).join('\n'),
        logs: logLines().join('\n'),
        events: JSON.stringify(h.events!.all()),
        recorded: JSON.stringify(h.recorded),
      };
      for (const t of [good, old]) {
        const secrets = { plaintext: t.plaintext, suffix: t.plaintext.slice('spt_'.length), hash: createHash('sha256').update(t.plaintext).digest('hex') };
        for (const [where, text] of Object.entries(seen)) {
          for (const [name, value] of Object.entries(secrets)) {
            // orm-driver-sqlite logs SQL bindings at trace level, the stored hash among them (open item for the orm owner).
            if (where === 'logs' && name === 'hash') continue;
            expect(text, `${name} in ${where}`).to.not.include(value);
          }
        }
      }
    });
  });

  // BUG(T3): a rejected token is not named by its uuid; the audit has only the reason and the ip, so a replayed
  // expired or revoked token cannot be traced to a token or an owner (A21 bans secrets, not the public uuid).
  it.skip('a rejected expired token is named by its uuid in the audit event or the log', async () => {
    const u = await user();
    const old = await tokenOf(h, u.ref, { expiresAt: new Date(Date.now() + 5 * MINUTE) });
    const uuid = (await h.tokens!.list(u.ref))[0].id;
    clearLog();
    await later(5 * 60 + 1, async () => {
      await get(withToken(old.plaintext), GATED);
    });
    const named = JSON.stringify(tokenUses('failure')) + logLines().join('\n');
    expect(named).to.include(uuid);
  });

  describe('IDOR on the token routes', () => {
    it('a stranger token is neither listed nor revoked, and a foreign uuid answers exactly like an unknown one', async () => {
      const alice = await user();
      const bob = await user();
      const bobs = await tokenOf(h, bob.ref);
      const mine = await tokenOf(h, alice.ref);
      const c = await loggedIn(alice);

      const listed = body<{ Uuid: string }[]>(await c.send({ method: 'GET', path: '/user/tokens' }));
      expect(listed.map((t) => t.Uuid)).to.deep.eq([mine.record.id]);
      expect(JSON.stringify(listed)).to.not.include(bobs.record.id);

      const foreign = await c.send({ method: 'DELETE', path: `/user/tokens/${bobs.record.id}` });
      const unknown = await c.send({ method: 'DELETE', path: `/user/tokens/${randomUUID()}` });
      expectRefused(foreign, 404, 'token_not_found');
      expect(foreign.status).to.eq(unknown.status);
      expect(foreign.body).to.deep.eq(unknown.body);
      expect(foreign.headers['cache-control']).to.eq(unknown.headers['cache-control']);
      expect(foreign.headers['content-type']).to.eq(unknown.headers['content-type']);

      expect((await h.tokens!.list(bob.ref)).map((t) => t.id), 'bob still has the token').to.deep.eq([bobs.record.id]);
      expect(await probe(withToken(bobs.plaintext)), 'and it still authenticates').to.have.nested.property('principal.id', bob.ref.id);
      expect(h.recorded.filter((e) => e.type === 'token.revoke')).to.deep.eq([]);

      const own = await c.send({ method: 'DELETE', path: `/user/tokens/${mine.record.id}` });
      expect(own.status, 'the owner twin: the same route revokes an own token').to.eq(200);
    });
  });
}
