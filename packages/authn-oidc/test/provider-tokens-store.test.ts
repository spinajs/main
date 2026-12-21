import { expect } from 'chai';
import 'mocha';
import { AuthnAudit } from '@spinajs/authn';
import type { AuthnLoginIdentifiedInput } from '@spinajs/authn';
import { AuthnEventListener } from '@spinajs/authn/contracts';
import type { AuthenticationResult, IdentityRef, SessionHandle } from '@spinajs/authn/contracts';
import { MemoryProviderTokenStore } from '@spinajs/authn-testing';
import { ActionHook } from '@spinajs/hooks';
import type { ActionPattern, AfterContext } from '@spinajs/hooks';
import { refusingHook } from '@spinajs/hooks/testing';

import { ENV, world } from './support/world.js';
import { A, OID, ORGS, issuerOf, orgIdp } from './support/entra-orgs.js';
import { encodeFlow, flowCookieName, flowSecrets, sessionBindingOf } from '../src/flow/cookie.js';
import { CapturedTokenSet } from '../src/token/captured.js';
import type { OidcTokenCapture } from '../src/provider.js';
import { ProviderTokenKeeper } from '../src/tokens/keeper.js';
import { ProviderTokenLoginHook } from '../src/tokens/login-hook.js';
import { missingScopes, normaliseScopes } from '../src/tokens/scopes.js';

const ACCESS = { access: { scopes: ['Files.ReadWrite'] }, linking: { jit: true } };
const JIT = { jit: true, byVerifiedEmail: false };
const FLOW = flowCookieName(ENV);
const KNOWN = { status: async () => ({ exists: true, active: true, banned: false, deleted: false }) };

type World = Awaited<ReturnType<typeof world>>;

async function sessionOf(w: World, id: IdentityRef, ageSeconds = 0): Promise<SessionHandle> {
  return w.sessions.issue(id, { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date(Date.now() - ageSeconds * 1000) });
}

describe('authn-oidc: keeping provider tokens', function () {
  this.timeout(20000);

  it('a login keeps the token set for the identity it signed in', async () => {
    const store = new MemoryProviderTokenStore();
    const w = await world({ provider: ACCESS, linking: JIT, tokens: store });
    w.idp.grantScope = 'openid Files.ReadWrite offline_access';
    const { done } = await w.roundTrip({ claims: { sub: 'user-1' } });
    expect(done.status).to.eq(303);
    const link = await w.links.find('oidc:corp', 'user-1');
    const rec = await store.get(link!.identity, 'corp');
    expect(rec?.subject).to.eq('user-1');
    expect(rec?.refreshToken).to.be.a('string');
    expect(rec?.scopes).to.deep.eq(['openid', 'Files.ReadWrite', 'offline_access']);
    expect(rec?.accessTokenExpiresAt).to.be.instanceOf(Date);
    const stored = w.events.ofType('provider-token.store');
    expect(stored).to.have.length(1);
    expect(stored[0].data).to.deep.eq({ provider: 'corp', grant: 'login', scopes: ['openid', 'Files.ReadWrite', 'offline_access'] });
    expect(JSON.stringify(w.events.all())).not.to.contain(rec!.refreshToken!);
    expect(JSON.stringify(w.events.all())).not.to.contain(rec!.accessToken!);
    expect(w.logged.join('\n')).not.to.contain(rec!.refreshToken!);
    const session = await w.sessions.restore(done.cookies.find((c) => c.Name === 'ssid')!.Value);
    expect(JSON.stringify([...session!.data.entries()])).not.to.contain(rec!.accessToken!);
  });

  it('the set is stored before the other after hooks of authn.login.identified run', async () => {
    const store = new MemoryProviderTokenStore();
    const seen: (string | null)[] = [];
    class GroupsHook extends ActionHook<'authn.login.identified'> {
      public readonly actions: readonly ActionPattern[] = ['authn.login.identified'];
      public async after(ctx: AfterContext<'authn.login.identified'>): Promise<void> {
        seen.push((await store.get(ctx.input.identity, 'corp'))?.accessToken ?? null);
      }
    }
    const w = await world({ provider: ACCESS, linking: JIT, tokens: store, hooks: [new GroupsHook()] });
    w.idp.grantScope = 'openid Files.ReadWrite offline_access';
    await w.roundTrip({ claims: { sub: 'user-1' } });
    expect(seen).to.have.length(1);
    expect(seen[0]).to.be.a('string');
  });

  it('a before hook that refuses the login leaves nothing stored, also when it runs after the keeping hook', async () => {
    const store = new MemoryProviderTokenStore();
    const w = await world({ provider: ACCESS, linking: JIT, tokens: store, hooks: [refusingHook('authn.login.identified', 'no_company', { order: 2000 })] });
    w.idp.grantScope = 'openid Files.ReadWrite';
    const { done } = await w.roundTrip({ claims: { sub: 'user-1' } });
    expect(done.status).to.eq(401);
    expect(store.rows.size).to.eq(0);
  });

  it('a banned identity stores nothing: the set is kept only after the core admitted the login', async () => {
    const store = new MemoryProviderTokenStore();
    const w = await world({ provider: ACCESS, tokens: store });
    const alice = w.identities.add({ login: 'alice@example.test', status: { banned: true } });
    await w.links.link(alice, { provider: 'oidc:corp', subject: 'user-1' });
    w.idp.grantScope = 'openid Files.ReadWrite';
    const { done } = await w.roundTrip({ claims: { sub: 'user-1' } });
    expect(done.status).to.eq(401);
    expect(store.rows.size).to.eq(0);
  });

  it('the hook stores nothing for a login the core refused after identifying it, and stores for success and mfa_required', async () => {
    // An after hook also runs when the implementation returns a failure (MFA policy, a refusing authn.session.start hook).
    const w = await world({ provider: ACCESS });
    const ctx = w.request({}).ctx;
    const identity: IdentityRef = { type: 'user', id: 'alice' };
    const run = async (output: AuthenticationResult): Promise<number> => {
      const store = new MemoryProviderTokenStore();
      const keeper = new ProviderTokenKeeper({ store, audit: AuthnAudit.over([]), identities: KNOWN });
      const capture = { tokens: new CapturedTokenSet({ accessToken: 'at', refreshToken: 'rt' }, 'sub-1') };
      const release = keeper.hold('corp', capture);
      const input: AuthnLoginIdentifiedInput = { identity, strategy: 'oidc:corp', method: 'oidc', external: { provider: 'oidc:corp', subject: 'sub-1' }, attributes: {}, ctx };
      await new ProviderTokenLoginHook(keeper, new Map([['corp', w.provider]])).after({ action: 'authn.login.identified', input, output, bag: new Map(), depth: 0 });
      release();
      return store.rows.size;
    };
    expect(await run({ status: 'failure', reason: 'invalid_credentials' })).to.eq(0);
    expect(await run({ status: 'mfa_required', pending: { id: 'pending-1', state: 'pending' }, steps: ['totp'] })).to.eq(1);
    expect(await run({ status: 'success', identity, facts: { method: 'oidc', strategy: 'oidc:corp', assurance: 'aal1', mfa: [] } })).to.eq(1);
  });

  it("a login keeps only the held set of its own subject, never another login's", async () => {
    const store = new MemoryProviderTokenStore();
    const w = await world({ provider: ACCESS });
    const ctx = w.request({}).ctx;
    const keeper = new ProviderTokenKeeper({ store, audit: AuthnAudit.over([]), identities: KNOWN });
    const alice: IdentityRef = { type: 'user', id: 'alice' };
    const a = { tokens: new CapturedTokenSet({ accessToken: 'at-a', refreshToken: 'rt-a' }, 'sub-a') };
    const b = { tokens: new CapturedTokenSet({ accessToken: 'at-b', refreshToken: 'rt-b' }, 'sub-b') };
    const releases = [keeper.hold('corp', a), keeper.hold('corp', b)];
    const input: AuthnLoginIdentifiedInput = { identity: alice, strategy: 'oidc:corp', method: 'oidc', external: { provider: 'oidc:corp', subject: 'sub-a' }, attributes: {}, ctx };
    const output: AuthenticationResult = { status: 'success', identity: alice, facts: { method: 'oidc', strategy: 'oidc:corp', assurance: 'aal1', mfa: [] } };
    await new ProviderTokenLoginHook(keeper, new Map([['corp', w.provider]])).after({ action: 'authn.login.identified', input, output, bag: new Map(), depth: 0 });
    releases.forEach((release) => release());
    expect(store.rows.size).to.eq(1);
    const rec = await store.get(alice, 'corp');
    expect(rec?.subject).to.eq('sub-a');
    expect(rec?.accessToken).to.eq('at-a');
    expect(b.tokens?.subject).to.eq('sub-b');
  });

  it('a provider without access stores nothing', async () => {
    const store = new MemoryProviderTokenStore();
    const w = await world({ provider: { linking: { jit: true } }, linking: JIT, tokens: store });
    await w.roundTrip({ claims: { sub: 'user-1' } });
    expect(store.rows.size).to.eq(0);
  });

  it('a second login without a refresh token keeps the stored one of the same subject', async () => {
    const store = new MemoryProviderTokenStore();
    const w = await world({ provider: ACCESS, linking: JIT, tokens: store });
    w.idp.grantScope = 'openid Files.ReadWrite';
    await w.roundTrip({ claims: { sub: 'user-1' } });
    const identity = (await w.links.find('oidc:corp', 'user-1'))!.identity;
    const first = (await store.get(identity, 'corp'))!.refreshToken;
    w.idp.grantScope = null;
    await w.roundTrip({ claims: { sub: 'user-1' } });
    const after = (await store.get(identity, 'corp'))!;
    expect(after.refreshToken).to.eq(first);
    expect(after.scopes).to.have.members(['openid', 'email', 'profile', 'Files.ReadWrite', 'offline_access']);
  });

  describe('a set without a scope answer (D-FL2-5)', () => {
    const alice: IdentityRef = { type: 'user', id: 'alice' };
    const asked = ['openid', 'Files.ReadWrite'];

    async function keptAfterEarlierRow(set: { accessToken: string; refreshToken?: string }, earlierRefreshToken: string | null = 'rt-0') {
      const store = new MemoryProviderTokenStore();
      const w = await world({ provider: ACCESS });
      await store.save({ identity: alice, provider: 'corp', subject: 'sub-1', accessToken: 'at-0', accessTokenExpiresAt: null, refreshToken: earlierRefreshToken, scopes: ['Mail.Send'] });
      const keeper = new ProviderTokenKeeper({ store, audit: AuthnAudit.over([]), identities: KNOWN });
      expect(await keeper.keep(alice, w.provider, { tokens: new CapturedTokenSet(set, 'sub-1') }, w.request({}).ctx, 'login', asked)).to.eq(true);
      return (await store.get(alice, 'corp'))!;
    }

    it('keeps the earlier scopes when it carries the earlier refresh token over', async () => {
      const rec = await keptAfterEarlierRow({ accessToken: 'at-1' });
      expect(rec.refreshToken).to.eq('rt-0');
      expect(rec.scopes).to.have.members(['Mail.Send', ...asked]);
    });

    it('records the asked scopes only when it brings a new refresh token', async () => {
      const rec = await keptAfterEarlierRow({ accessToken: 'at-1', refreshToken: 'rt-1' });
      expect(rec.refreshToken).to.eq('rt-1');
      expect(rec.scopes).to.deep.eq(asked);
    });

    it('records the asked scopes only when the earlier row holds no refresh token to carry over', async () => {
      const rec = await keptAfterEarlierRow({ accessToken: 'at-1' }, null);
      expect(rec.refreshToken).to.eq(null);
      expect(rec.scopes).to.deep.eq(asked);
    });
  });

  it("an mfa_required login keeps the set under the pending session's identity", async () => {
    const store = new MemoryProviderTokenStore();
    const w = await world({ provider: ACCESS, linking: JIT, tokens: store, mfa: ['totp'] });
    w.idp.grantScope = 'openid Files.ReadWrite';
    const { done } = await w.roundTrip({ claims: { sub: 'user-1' } });
    expect(done.status).to.eq(303);
    const identity = (await w.links.find('oidc:corp', 'user-1'))!.identity;
    expect((await store.get(identity, 'corp'))?.subject).to.eq('user-1');
  });

  it('keeps nothing for an identity the IdentityStore does not know or that is no user (code sign-up)', async () => {
    const store = new MemoryProviderTokenStore();
    const audit = AuthnAudit.over([]);
    const unknown = { status: async () => ({ exists: false, active: false, banned: false, deleted: false }) };
    const w = await world({ provider: ACCESS });
    const capture = () => ({ tokens: new CapturedTokenSet({ accessToken: 'at', refreshToken: 'rt' }, 'sub-1') });
    const ctx = w.request({}).ctx;
    expect(await new ProviderTokenKeeper({ store, audit, identities: unknown }).keep({ type: 'user', id: 'ghost' }, w.provider, capture(), ctx, 'login')).to.eq(false);
    expect(await new ProviderTokenKeeper({ store, audit, identities: KNOWN }).keep({ type: 'signup', id: 'p-1' }, w.provider, capture(), ctx, 'login')).to.eq(false);
    expect(store.rows.size).to.eq(0);
    expect(await new ProviderTokenKeeper({ store, audit, identities: KNOWN }).keep({ type: 'user', id: 'alice' }, w.provider, capture(), ctx, 'login')).to.eq(true);
  });

  describe('an account blocked while its flow still runs (D-FL2-30)', () => {
    const ACTIVE = { exists: true, active: true, banned: false, deleted: false };
    const BLOCKED = {
      banned: { ...ACTIVE, banned: true },
      deactivated: { ...ACTIVE, active: false },
      deleted: { ...ACTIVE, deleted: true },
    };
    const alice: IdentityRef = { type: 'user', id: 'alice' };

    /** A world whose keeper asks `account.status`; `onRead` runs before the nth status read answers. */
    async function blockable(onRead: (read: number) => Promise<void> | void = () => undefined) {
      const store = new MemoryProviderTokenStore();
      const account = { status: ACTIVE, reads: 0 };
      const identities = {
        status: async () => {
          await onRead(++account.reads);
          return account.status;
        },
      };
      const w = await world({ provider: ACCESS, tokens: store, identities });
      const keep = () => w.keeper!.keep(alice, w.provider, { tokens: new CapturedTokenSet({ accessToken: 'at-1', refreshToken: 'rt-1' }, 'sub-1') }, w.request({}).ctx, 'login');
      return { store, account, w, keep };
    }

    for (const [state, status] of Object.entries(BLOCKED)) {
      it(`${state} before the save: nothing is written`, async () => {
        const { store, account, w, keep } = await blockable();
        account.status = status;
        expect(await keep()).to.eq(false);
        expect(store.rows.size).to.eq(0);
        expect(w.events.ofType('provider-token.store')).to.have.length(0);
      });

      it(`${state} after the first status read, its removal already done: the row written after it holds no token`, async () => {
        const { store, account, w, keep } = await blockable();
        const save = store.save.bind(store);
        store.save = async (r) => {
          account.status = status;
          await store.remove(alice);
          return save(r);
        };
        expect(await keep()).to.eq(false);
        const rec = await store.get(alice, 'corp');
        expect(rec).to.include({ accessToken: null, refreshToken: null, revokedReason: 'account_blocked' });
        expect(w.events.ofType('provider-token.store')).to.have.length(0);
      });
    }

    it('an account that stays active costs one more status read and keeps its row', async () => {
      const { store, account, w, keep } = await blockable();
      expect(await keep()).to.eq(true);
      expect(account.reads).to.eq(2);
      expect(await store.get(alice, 'corp')).to.include({ accessToken: 'at-1', refreshToken: 'rt-1', revokedAt: null });
      expect(w.events.ofType('provider-token.store')).to.have.length(1);
    });

    it('a newer row than the one this flow wrote stays', async () => {
      const { store, account, keep } = await blockable(async (read) => {
        if (read !== 2) return;
        account.status = BLOCKED.banned;
        await store.save({ identity: alice, provider: 'corp', subject: 'sub-1', accessToken: 'at-2', accessTokenExpiresAt: null, refreshToken: 'rt-2', scopes: [] });
      });
      expect(await keep()).to.eq(false);
      expect(await store.get(alice, 'corp')).to.include({ accessToken: 'at-2', refreshToken: 'rt-2', revokedAt: null });
    });

    it('a second status read that fails keeps the row and the login, and warns without a token', async () => {
      const store = new MemoryProviderTokenStore();
      let reads = 0;
      const identities = {
        status: async () => {
          if (++reads === 2) throw new Error('db down');
          return ACTIVE;
        },
      };
      const w = await world({ provider: ACCESS, linking: JIT, tokens: store, identities });
      w.idp.grantScope = 'openid Files.ReadWrite';
      const { done } = await w.roundTrip({ claims: { sub: 'user-1' } });
      expect(done.status).to.eq(303);
      const [rec] = store.rows.values();
      expect(rec.refreshToken).to.be.a('string');
      expect(w.events.ofType('provider-token.store')).to.have.length(1);
      const logged = w.logged.join('\n');
      expect(logged).to.contain('could not be checked again').and.not.to.contain('could not be stored');
      for (const secret of ['db down', rec.accessToken!, rec.refreshToken!, rec.subject]) expect(logged).not.to.contain(secret);
    });

    it('a row that cannot be revoked is named as left behind, not as unstored', async () => {
      const { store, account, w, keep } = await blockable((read) => {
        if (read === 2) account.status = BLOCKED.banned;
      });
      store.markRevoked = async () => {
        throw new Error('db down');
      };
      expect(await keep()).to.eq(false);
      const logged = w.logged.join('\n');
      expect(logged).to.contain('stayed stored for a blocked account').and.not.to.contain('could not be stored');
      expect(logged).not.to.contain('db down');
      expect(w.events.ofType('provider-token.store')).to.have.length(0);
    });
  });

  it('hands the store only scope tokens: white space splits an entry, an empty one is dropped, a comma stays', async () => {
    const store = new MemoryProviderTokenStore();
    const w = await world({ provider: ACCESS });
    const keeper = new ProviderTokenKeeper({ store, audit: AuthnAudit.over([]), identities: KNOWN });
    const alice: IdentityRef = { type: 'user', id: 'alice' };
    const capture = { tokens: new CapturedTokenSet({ accessToken: 'at', scope: ['repo,gist', 'a\tb', '', 'a'] }, 'sub-1') };
    expect(await keeper.keep(alice, w.provider, capture, w.request({}).ctx, 'login')).to.eq(true);
    expect((await store.get(alice, 'corp'))?.scopes).to.deep.eq(['repo,gist', 'a', 'b']);
  });

  it('a store failure does not fail the login and logs no token', async () => {
    const store = new MemoryProviderTokenStore();
    const tokens: string[] = [];
    store.save = async (r) => {
      tokens.push(...[r.accessToken, r.refreshToken].filter((t) => t !== null));
      throw new Error('db down');
    };
    const w = await world({ provider: ACCESS, linking: JIT, tokens: store });
    w.idp.grantScope = 'openid Files.ReadWrite';
    const { done } = await w.roundTrip({ claims: { sub: 'user-1' } });
    expect(done.status).to.eq(303);
    const logged = w.logged.join('\n');
    expect(logged).to.contain('could not be stored');
    expect(logged).not.to.contain('db down');
    expect(tokens).to.have.length(2);
    for (const token of tokens) expect(logged).not.to.contain(token);
    expect(w.events.ofType('provider-token.store')).to.have.length(0);
  });

  it('a keeping hook the runner abandons on timeout stores the set once', async () => {
    const store = new MemoryProviderTokenStore();
    let saves = 0;
    const save = store.save.bind(store);
    store.save = async (r) => {
      saves++;
      await new Promise((resolve) => setTimeout(resolve, 400));
      return save(r);
    };
    const w = await world({ provider: ACCESS, linking: JIT, tokens: store, hookTimeoutMs: 100 });
    w.idp.grantScope = 'openid Files.ReadWrite';
    const { done } = await w.roundTrip({ claims: { sub: 'user-1' } });
    expect(done.status).to.eq(303);
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(saves).to.eq(1);
    expect(w.events.ofType('provider-token.store')).to.have.length(1);
  });

  it('a token set whose audit event a blocking listener refuses is not kept, and the log says why', async () => {
    class AuditDown extends AuthnEventListener {
      public override get blocking(): boolean {
        return true;
      }
      public async on(): Promise<void> {
        throw new Error('audit down');
      }
    }
    const store = new MemoryProviderTokenStore();
    const warned: string[] = [];
    const w = await world({ provider: ACCESS });
    const keeper = new ProviderTokenKeeper({
      store,
      audit: AuthnAudit.over([new AuditDown()]),
      identities: KNOWN,
      log: { warn: (_fields: unknown, message?: unknown) => void warned.push(String(message)) },
    });
    const kept = await keeper.keep({ type: 'user', id: 'alice' }, w.provider, { tokens: new CapturedTokenSet({ accessToken: 'at', refreshToken: 'rt' }, 'sub-1') }, w.request({}).ctx, 'login');
    expect(kept).to.eq(false);
    expect(store.rows.size).to.eq(0);
    expect(warned.join('\n')).to.contain('audit event').and.not.to.contain('could not be stored');
  });

  it('a link keeps the set under the linking session identity', async () => {
    const store = new MemoryProviderTokenStore();
    const w = await world({ provider: ACCESS, tokens: store });
    const alice = w.identities.add({ login: 'alice@example.test' });
    const session = await sessionOf(w, alice);
    w.idp.grantScope = 'openid Files.ReadWrite offline_access';
    const begun = await w.login.beginLink('corp', { ...w.request(), session });
    const query = w.idp.authorize(begun.location!, { claims: { sub: 'kc-9' } });
    const done = await w.login.callback('corp', { ...w.request(query, { [FLOW]: w.flowOf(begun) }), session });
    expect(done.status).to.eq(303);
    expect((await store.get(alice, 'corp'))?.subject).to.eq('kc-9');
    expect(w.events.ofType('provider-token.store').map((e) => e.data?.grant)).to.deep.eq(['link']);
  });

  it('a refused link keeps nothing', async () => {
    const store = new MemoryProviderTokenStore();
    const w = await world({ provider: ACCESS, tokens: store });
    const alice = w.identities.add({ login: 'alice@example.test' });
    const bob = w.identities.add({ login: 'bob@example.test' });
    await w.links.link(bob, { provider: 'oidc:corp', subject: 'kc-bob' });
    const session = await sessionOf(w, alice);
    w.idp.grantScope = 'openid Files.ReadWrite';
    const begun = await w.login.beginLink('corp', { ...w.request(), session });
    const query = w.idp.authorize(begun.location!, { claims: { sub: 'kc-bob' } });
    expect((await w.login.callback('corp', { ...w.request(query, { [FLOW]: w.flowOf(begun) }), session })).status).to.eq(401);
    expect(store.rows.size).to.eq(0);
  });

  it('a re-authentication keeps the set under the session identity', async () => {
    const store = new MemoryProviderTokenStore();
    const w = await world({ provider: ACCESS, tokens: store });
    const alice = w.identities.add({ login: 'alice@example.test' });
    await w.links.link(alice, { provider: 'oidc:corp', subject: 'kc-1' });
    const session = await sessionOf(w, alice, 400);
    w.idp.grantScope = 'openid Files.ReadWrite';
    const begun = await w.login.beginReauth('corp', { ...w.request(), session });
    const query = w.idp.authorize(begun.location!, { claims: { sub: 'kc-1' } });
    const done = await w.login.callback('corp', { ...w.request(query, { [FLOW]: w.flowOf(begun) }), session });
    expect(done.status).to.eq(303);
    expect((await store.get(alice, 'corp'))?.subject).to.eq('kc-1');
    expect(w.events.ofType('provider-token.store').map((e) => e.data?.grant)).to.deep.eq(['reauth']);
  });

  it('a re-authentication whose session cannot be read back keeps nothing, and the log names only the error class', async () => {
    const store = new MemoryProviderTokenStore();
    const w = await world({ provider: ACCESS, tokens: store });
    const alice = w.identities.add({ login: 'alice@example.test' });
    await w.links.link(alice, { provider: 'oidc:corp', subject: 'kc-1' });
    const session = await sessionOf(w, alice, 400);
    w.idp.grantScope = 'openid Files.ReadWrite';
    const begun = await w.login.beginReauth('corp', { ...w.request(), session });
    const query = w.idp.authorize(begun.location!, { claims: { sub: 'kc-1' } });
    const reissue = w.sessions.reissue.bind(w.sessions);
    w.sessions.reissue = async (from, opts) => {
      const next = await reissue(from, opts);
      w.sessions.restore = async () => {
        throw new Error('session db down');
      };
      return next;
    };
    const done = await w.login.callback('corp', { ...w.request(query, { [FLOW]: w.flowOf(begun) }), session });
    expect(done.status).to.eq(303);
    expect(store.rows.size).to.eq(0);
    expect(w.logged.join('\n')).to.contain('the session could not be read').and.not.to.contain('session db down');
  });

  it('keeps the scopes Entra answers as granted, and missingScopes reads them', async () => {
    const store = new MemoryProviderTokenStore();
    const w = await world({ idp: await orgIdp(), provider: { ...ORGS, access: { scopes: ['Files.ReadWrite'] } }, tokens: store });
    const alice = w.identities.add({ login: 'alice@example.test' });
    await w.links.link(alice, { provider: 'oidc:corp', subject: `${A}:${OID}` });
    // Entra: full resource URIs, lower-cased, no offline_access.
    w.idp.grantScope = 'https://graph.microsoft.com/files.readwrite https://graph.microsoft.com/user.read openid profile email';
    const { done } = await w.roundTrip({ claims: { sub: 'pairwise-1', oid: OID, tid: A, iss: issuerOf(A) } });
    expect(done.status).to.eq(303);
    const rec = (await store.get(alice, 'corp'))!;
    expect(rec.scopes).to.deep.eq(['https://graph.microsoft.com/files.readwrite', 'https://graph.microsoft.com/user.read', 'openid', 'profile', 'email']);
    expect(missingScopes('entra', w.provider.options.access!.scopes, rec.scopes)).to.deep.eq([]);
    expect(missingScopes('entra', ['Files.ReadWrite', 'Sites.Read.All'], rec.scopes)).to.deep.eq(['Sites.Read.All']);
  });

  it('an admin consent proof captures no token set, so nothing is kept, and an admin consent flow logs nobody in', async () => {
    const store = new MemoryProviderTokenStore();
    const w = await world({ idp: await orgIdp(), provider: { ...ORGS, access: { scopes: ['Files.ReadWrite'] } }, tokens: store });
    w.idp.grantScope = 'openid profile Files.ReadWrite';
    const redirectUri = 'https://app.example.test/auth/oidc/corp/admin-consent/callback';
    const begun = await w.provider.begin({ redirectUri, mode: 'admin-consent-proof', sessionHash: sessionBindingOf('raw-session-id'), tenant: A, now: new Date() });
    w.idp.extraTokenUrls.add(`https://login.microsoftonline.com/${A}/oauth2/v2.0/token`);
    const query = w.idp.authorize(begun.location, { claims: { sub: 'p', oid: OID, tid: A, iss: issuerOf(A) } }, { authorizationEndpoint: `https://login.microsoftonline.com/${A}/oauth2/v2.0/authorize` });
    const capture: OidcTokenCapture = {};
    await w.provider.complete(begun.flow, query, new Date(), capture);
    expect(await w.keeper!.keep({ type: 'user', id: 'admin' }, w.provider, capture, w.request({}).ctx, 'login')).to.eq(false);

    const consent = await w.provider.beginAdminConsent({ redirectUri, sessionHash: sessionBindingOf('raw-session-id'), scopes: ['https://graph.microsoft.com/.default'], now: new Date() });
    const done = await w.login.callback('corp', w.request({ admin_consent: 'True', tenant: A, state: flowSecrets(consent.flow).state }, { [FLOW]: encodeFlow(consent.flow) }));
    expect(done.status).to.eq(401);
    expect(store.rows.size).to.eq(0);
  });

  it('normalises Entra scopes and ignores OIDC ones', () => {
    expect(normaliseScopes('entra', ['https://graph.microsoft.com/Files.Read', 'openid', 'offline_access', 'Mail.Send'])).to.deep.eq(['files.read', 'mail.send']);
    expect(missingScopes('entra', ['Files.Read', 'Sites.Read.All'], ['files.read', 'openid'])).to.deep.eq(['Sites.Read.All']);
    expect(missingScopes('google', ['https://www.googleapis.com/auth/drive.file'], ['https://www.googleapis.com/auth/drive.file'])).to.deep.eq([]);
  });
});
