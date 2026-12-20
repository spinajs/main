import { expect } from 'chai';
import 'mocha';
import { inspect } from 'node:util';
import { AUTHN_CONFIGURATION_SCHEMA, AuthnAudit, AuthnEventListener, IdentityLinkStore, IdentityStore, MemoryNonceStore, NonceStore, ProviderTokenStore } from '@spinajs/authn';
import type { IdentityRef, ProviderTokenRecord, ProviderTokenWrite } from '@spinajs/authn/contracts';
import { FakeIdentityStore, MemoryLinkStore, MemoryProviderTokenStore, RecordingEventListener } from '@spinajs/authn-testing';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import type { Class, IContainer } from '@spinajs/di';
import { UnexpectedServerError } from '@spinajs/exceptions';

import { OidcHttpClient } from '../src/http/client.js';
import { AUTHN_OIDC_CONFIGURATION_SCHEMA } from '../src/options/schema.js';
import { OidcProvider } from '../src/provider.js';
import { ConsentRequired, ProviderAccessToken, ProviderTokenBroker, ProviderTokens, ProviderTokensRefused, principalIdentity } from '../src/tokens/index.js';
import { readOidcOptions } from './support/oidc-config.js';
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FAKE_ISSUER, FakeIdp } from './support/fake-idp.js';
import { LoopbackOidcHttpClient, closedOrigin } from './support/loopback-idp.js';

const TENANT = '0b7e7c6d-5a4b-4c3d-8e2f-1a0b9c8d7e6f';
const ALICE: IdentityRef = { type: 'user', id: 'alice' };
const HOUR = 3600_000;

async function setup(preset: 'entra' | 'google' = 'entra', http?: OidcHttpClient) {
  const issuer = preset === 'entra' ? `https://login.microsoftonline.com/${TENANT}/v2.0` : 'https://accounts.google.com';
  const idp = new FakeIdp(issuer);
  const provider = preset === 'entra' ? { preset, tenant: TENANT } : { preset };
  const options = readOidcOptions({ providers: { corp: { ...provider, clientId: FAKE_CLIENT_ID, clientSecret: { secret: FAKE_CLIENT_SECRET }, access: { scopes: ['Files.ReadWrite'], incrementalScopes: ['Sites.Read.All'] } } } }, 'production').providers.get('corp')!;
  const store = new MemoryProviderTokenStore();
  const links = new MemoryLinkStore();
  await links.link(ALICE, { provider: 'oidc:corp', subject: 'sub-1' });
  const events = new RecordingEventListener();
  const audit = AuthnAudit.over([events]);
  let now = new Date('2026-12-19T10:00:00Z');
  const broker = new ProviderTokenBroker({
    providers: new Map([['corp', new OidcProvider(options, idp, new MemoryNonceStore(), false)]]),
    store,
    links,
    http: http ?? idp,
    audit,
    consentUrl: (p, s) => `https://app.example.test/auth/oidc/${p}/consent?scopes=${encodeURIComponent(s.join(' '))}`,
    now: () => now,
  });
  const seed = async (over: Partial<ProviderTokenWrite> = {}): Promise<ProviderTokenRecord> => {
    idp.refreshTokens.set('rt-1', { scope: 'files.readwrite' });
    return store.save({ identity: ALICE, provider: 'corp', subject: 'sub-1', accessToken: 'at-1', accessTokenExpiresAt: new Date(now.getTime() + HOUR), refreshToken: 'rt-1', scopes: ['files.readwrite'], ...over });
  };
  return { idp, store, links, events, audit, broker, seed, tick: (ms: number) => (now = new Date(now.getTime() + ms)) };
}

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error('expected a rejection');
}

describe('authn-oidc: ProviderTokenBroker', () => {
  it('returns a still-valid access token without a network call and audits the use', async () => {
    const s = await setup();
    await s.seed();
    const t = await s.broker.accessToken(ALICE, 'corp');
    expect(t.token).to.eq('at-1');
    expect(s.idp.count(s.idp.tokenUrl)).to.eq(0);
    await s.audit.settled();
    expect(s.events.ofType('provider-token.use')[0].data).to.deep.eq({ provider: 'corp', scopes: ['Files.ReadWrite'], refreshed: false });
    await s.broker.accessToken(ALICE, 'corp', ['Files.ReadWrite'], { action: 'msgraph.files.upload' });
    await s.audit.settled();
    expect(s.events.ofType('provider-token.use')[1].data).to.deep.include({ action: 'msgraph.files.upload' });
  });

  it('refreshes a token that expires within 300 s, stores the rotated refresh token and audits refresh', async () => {
    const s = await setup();
    const v1 = await s.seed({ accessTokenExpiresAt: new Date('2026-12-19T10:04:00Z') });
    const t = await s.broker.accessToken(ALICE, 'corp');
    expect(t.token).not.to.eq('at-1');
    const rec = (await s.store.get(ALICE, 'corp'))!;
    expect(rec.refreshToken).not.to.eq('rt-1');
    expect(rec.version).to.be.greaterThan(v1.version);
    expect(s.events.ofType('provider-token.refresh')).to.have.length(1);
    expect(JSON.stringify(s.events.all())).not.to.contain(rec.refreshToken!);
  });

  it('ten parallel calls refresh once', async () => {
    const s = await setup();
    await s.seed({ accessToken: null, accessTokenExpiresAt: null });
    const release = s.idp.hold(s.idp.tokenUrl);
    const all = Array.from({ length: 10 }, () => s.broker.accessToken(ALICE, 'corp'));
    await new Promise((resolve) => setImmediate(resolve));
    release();
    const tokens = await Promise.all(all);
    expect(new Set(tokens.map((t) => t.token)).size).to.eq(1);
    expect(s.idp.count(s.idp.tokenUrl)).to.eq(1);
  });

  it('a lost compare-and-set re-reads and returns what the other process stored', async () => {
    const s = await setup();
    await s.seed({ accessToken: null, accessTokenExpiresAt: null });
    const saveIf = s.store.saveIf.bind(s.store);
    s.store.saveIf = async (r) => {
      await s.store.save({ ...r, accessToken: 'from-other-process', accessTokenExpiresAt: new Date('2026-12-19T11:00:00Z') });
      s.store.saveIf = saveIf;
      return null;
    };
    expect((await s.broker.accessToken(ALICE, 'corp')).token).to.eq('from-other-process');
  });

  it('invalid_grant marks the record revoked, audits revoke and throws ConsentRequired', async () => {
    const s = await setup();
    await s.seed({ accessToken: null, accessTokenExpiresAt: null });
    s.idp.refreshError = { error: 'invalid_grant', error_codes: [70008] };
    const err = (await rejection(s.broker.accessToken(ALICE, 'corp'))) as ConsentRequired;
    expect(err).to.be.instanceOf(ConsentRequired);
    expect(err.status).to.eq(409);
    expect(err.details).to.deep.eq({ consent_url: 'https://app.example.test/auth/oidc/corp/consent?scopes=Files.ReadWrite', provider: 'corp', missing_scopes: ['Files.ReadWrite'] });
    const rec = (await s.store.get(ALICE, 'corp'))!;
    expect(rec.revokedReason).to.eq('invalid_grant');
    expect(rec.refreshToken).to.eq(null);
    expect(s.events.ofType('provider-token.revoke')).to.have.length(1);
  });

  it('invalid_grant for a refresh token another writer has replaced revokes nothing and returns the newer token', async () => {
    const s = await setup();
    await s.seed({ accessToken: null, accessTokenExpiresAt: null });
    s.idp.refreshError = { error: 'invalid_grant' };
    const release = s.idp.hold(s.idp.tokenUrl);
    const pending = s.broker.accessToken(ALICE, 'corp');
    await new Promise((resolve) => setImmediate(resolve));
    // A login in another process stores a new grant while this refresh is on the wire.
    await s.store.save({ identity: ALICE, provider: 'corp', subject: 'sub-1', accessToken: 'from-login', accessTokenExpiresAt: new Date('2026-12-19T11:00:00Z'), refreshToken: 'rt-2', scopes: ['files.readwrite'] });
    release();
    expect((await pending).token).to.eq('from-login');
    const rec = (await s.store.get(ALICE, 'corp'))!;
    expect(rec.revokedAt).to.eq(null);
    expect(rec.refreshToken).to.eq('rt-2');
    expect(s.events.ofType('provider-token.revoke')).to.have.length(0);
  });

  it('a caller that needs another scope does not take the record of the flight it joined', async () => {
    const s = await setup('entra');
    await s.seed({ accessToken: null, accessTokenExpiresAt: null });
    const release = s.idp.hold(s.idp.tokenUrl);
    const files = s.broker.accessToken(ALICE, 'corp');
    const sites = s.broker.accessToken(ALICE, 'corp', ['Sites.Read.All']);
    await new Promise((resolve) => setImmediate(resolve));
    release();
    const [a, b] = await Promise.all([files, sites]);
    expect(a.scopes.map((x) => x.toLowerCase())).to.include('files.readwrite');
    expect(b.scopes.map((x) => x.toLowerCase())).to.include('sites.read.all');
    expect(s.idp.count(s.idp.tokenUrl)).to.eq(2);
  });

  it('a caller that joined a flight refused for another scope gets the token its own scopes allow', async () => {
    const s = await setup('entra');
    await s.seed({ accessToken: null, accessTokenExpiresAt: null });
    // Entra's shape: full resource URIs, lower case, no offline_access; the tenant did not grant Sites.Read.All.
    s.idp.on(s.idp.tokenUrl, () => ({ status: 200, json: { access_token: 'at-2', token_type: 'Bearer', expires_in: 3600, refresh_token: 'rt-2', scope: 'https://graph.microsoft.com/files.readwrite' } }));
    const release = s.idp.hold(s.idp.tokenUrl);
    const sites = rejection(s.broker.accessToken(ALICE, 'corp', ['Sites.Read.All']));
    const files = s.broker.accessToken(ALICE, 'corp');
    await new Promise((resolve) => setImmediate(resolve));
    release();
    const err = (await sites) as ConsentRequired;
    expect(err).to.be.instanceOf(ConsentRequired);
    expect(err.missingScopes).to.deep.eq(['Sites.Read.All']);
    expect((await files).token).to.eq('at-2');
    expect(s.idp.count(s.idp.tokenUrl)).to.eq(1);
  });

  it('a refresh that answers fewer scopes than asked is ConsentRequired naming the missing ones', async () => {
    const s = await setup('entra');
    await s.seed();
    s.idp.on(s.idp.tokenUrl, () => ({ status: 200, json: { access_token: 'at-2', token_type: 'Bearer', expires_in: 3600, refresh_token: 'rt-2', scope: 'files.readwrite' } }));
    const err = (await rejection(s.broker.accessToken(ALICE, 'corp', ['Sites.Read.All']))) as ConsentRequired;
    expect(err).to.be.instanceOf(ConsentRequired);
    expect(err.missingScopes).to.deep.eq(['Sites.Read.All']);
    expect(s.idp.count(s.idp.tokenUrl)).to.eq(1);
  });

  it('an Entra answer of full resource URIs in lower case covers the scopes asked for, and the row keeps the answer', async () => {
    const s = await setup('entra');
    await s.seed();
    s.idp.on(s.idp.tokenUrl, () => ({ status: 200, json: { access_token: 'at-2', token_type: 'Bearer', expires_in: 3600, refresh_token: 'rt-2', scope: 'https://graph.microsoft.com/files.readwrite https://graph.microsoft.com/sites.read.all' } }));
    const t = await s.broker.accessToken(ALICE, 'corp', ['Sites.Read.All']);
    expect(t.token).to.eq('at-2');
    expect((await s.store.get(ALICE, 'corp'))!.scopes).to.deep.eq(['https://graph.microsoft.com/files.readwrite', 'https://graph.microsoft.com/sites.read.all']);
    expect((await s.broker.accessToken(ALICE, 'corp', ['Files.ReadWrite', 'Sites.Read.All'])).token).to.eq('at-2');
    expect(s.idp.count(s.idp.tokenUrl)).to.eq(1);
  });

  it('a scope answer with other white space between its entries is stored as scope tokens', async () => {
    const s = await setup('entra');
    await s.seed({ accessToken: null, accessTokenExpiresAt: null });
    s.idp.on(s.idp.tokenUrl, () => ({ status: 200, json: { access_token: 'at-2', token_type: 'Bearer', expires_in: 3600, scope: 'files.readwrite\tsites.read.all' } }));
    expect((await s.broker.accessToken(ALICE, 'corp', ['Sites.Read.All'])).token).to.eq('at-2');
    const rec = (await s.store.get(ALICE, 'corp'))!;
    expect(rec.scopes).to.deep.eq(['files.readwrite', 'sites.read.all']);
    expect(rec.refreshToken).to.eq('rt-1');
  });

  it('dropAccessToken of a token issued for another provider drops nothing', async () => {
    const s = await setup();
    const seeded = await s.seed();
    await s.broker.dropAccessToken(ALICE, 'corp', new ProviderAccessToken('at-other', 'drive', [], null, seeded.version));
    expect((await s.store.get(ALICE, 'corp'))!.accessToken).to.eq('at-1');
  });

  it('dropAccessToken forgets the access token the resource refused, so the next call refreshes', async () => {
    const s = await setup();
    await s.seed();
    const refused = await s.broker.accessToken(ALICE, 'corp');
    await s.broker.dropAccessToken(ALICE, 'corp', refused);
    const dropped = (await s.store.get(ALICE, 'corp'))!;
    expect(dropped.accessToken).to.eq(null);
    expect(dropped.refreshToken).to.eq('rt-1');
    const next = await s.broker.accessToken(ALICE, 'corp');
    expect(next.token).not.to.eq('at-1');
    expect(s.idp.count(s.idp.tokenUrl)).to.eq(1);
    // A token read at an older version drops nothing.
    await s.broker.dropAccessToken(ALICE, 'corp', refused);
    expect((await s.store.get(ALICE, 'corp'))!.accessToken).to.eq(next.token);
  });

  it('a record whose tokens cannot be decrypted (both read as null) is ConsentRequired and stays for the next login to replace', async () => {
    const s = await setup();
    await s.seed({ accessToken: null, accessTokenExpiresAt: null, refreshToken: null });
    expect(await rejection(s.broker.accessToken(ALICE, 'corp'))).to.be.instanceOf(ConsentRequired);
    const rec = (await s.store.get(ALICE, 'corp'))!;
    expect(rec.revokedAt).to.eq(null);
    expect(s.idp.count(s.idp.tokenUrl)).to.eq(0);
  });

  it('a record whose refresh token cannot be decrypted serves its access token until it expires, then is ConsentRequired', async () => {
    const s = await setup();
    await s.seed({ refreshToken: null });
    expect((await s.broker.accessToken(ALICE, 'corp')).token).to.eq('at-1');
    s.tick(HOUR - 60_000);
    expect(await rejection(s.broker.accessToken(ALICE, 'corp'))).to.be.instanceOf(ConsentRequired);
    expect((await s.store.get(ALICE, 'corp'))!.revokedAt).to.eq(null);
    expect(s.idp.count(s.idp.tokenUrl)).to.eq(0);
  });

  it('AADSTS65001 and interaction_required ask for consent and leave the record alone', async () => {
    for (const body of [{ error: 'invalid_grant', error_codes: [65001] }, { error: 'invalid_grant', error_codes: [50076] }, { error: 'invalid_grant', error_codes: [50079] }, { error: 'interaction_required' }]) {
      const s = await setup();
      await s.seed({ accessToken: null, accessTokenExpiresAt: null });
      s.idp.refreshError = body;
      expect(await rejection(s.broker.accessToken(ALICE, 'corp'))).to.be.instanceOf(ConsentRequired);
      const rec = (await s.store.get(ALICE, 'corp'))!;
      expect(rec.revokedAt).to.eq(null);
      expect(rec.refreshToken).to.eq('rt-1');
      await s.audit.settled();
      expect(s.events.ofType('provider-token.revoke')).to.have.length(0);
    }
  });

  it('a transport failure keeps the record and is no ConsentRequired', async () => {
    const s = await setup();
    await s.seed({ accessToken: null, accessTokenExpiresAt: null });
    s.idp.fail(s.idp.tokenUrl);
    const err = await rejection(s.broker.accessToken(ALICE, 'corp'));
    expect(err).not.to.be.instanceOf(ConsentRequired);
    expect((await s.store.get(ALICE, 'corp'))!.refreshToken).to.eq('rt-1');
  });

  it('a refused connection is UnexpectedServerError without the credentials, keeps the record and revokes nothing', async () => {
    const s = await setup('entra', new LoopbackOidcHttpClient(await closedOrigin()));
    await s.seed({ accessToken: null, accessTokenExpiresAt: null });
    const err = await rejection(s.broker.accessToken(ALICE, 'corp'));
    expect(err).to.be.instanceOf(UnexpectedServerError);
    if (!(err instanceof UnexpectedServerError)) return;
    expect(err.message).to.eq('authn-oidc: the request to the provider failed (ECONNREFUSED)');
    const shown = inspect(err, { depth: 9, showHidden: true });
    for (const hidden of ['rt-1', FAKE_CLIENT_SECRET, '127.0.0.1']) expect(shown).not.to.contain(hidden);
    const rec = (await s.store.get(ALICE, 'corp'))!;
    expect([rec.refreshToken, rec.revokedAt]).to.deep.eq(['rt-1', null]);
    await s.audit.settled();
    expect(s.events.ofType('provider-token.revoke')).to.have.length(0);
  });

  it('another refusal keeps the record and names a registered error code only, never other provider text', async () => {
    for (const [error, named] of [['invalid_client', 'invalid_client'], ['tenant_says_no', 'an unregistered error']]) {
      const s = await setup();
      await s.seed({ accessToken: null, accessTokenExpiresAt: null });
      s.idp.refreshError = { error };
      const err = await rejection(s.broker.accessToken(ALICE, 'corp'));
      expect(err).to.be.instanceOf(UnexpectedServerError);
      if (!(err instanceof UnexpectedServerError)) return;
      expect(err.message).to.eq(`authn-oidc: the corp token endpoint refused a refresh: ${named}`);
      expect(inspect(err, { depth: 5 })).not.to.contain('tenant_says_no');
      expect((await s.store.get(ALICE, 'corp'))!.refreshToken).to.eq('rt-1');
    }
  });

  it('a refusal names the integer error codes of Entra, and no other member of the answer', async () => {
    const s = await setup();
    await s.seed({ accessToken: null, accessTokenExpiresAt: null });
    s.idp.refreshError = { error: 'invalid_client', error_codes: [7000215, '7000216', 1.5, 'rt-1'] };
    const err = await rejection(s.broker.accessToken(ALICE, 'corp'));
    expect(err).to.be.instanceOf(UnexpectedServerError);
    expect((err as Error).message).to.eq('authn-oidc: the corp token endpoint refused a refresh: invalid_client (codes 7000215)');
  });

  it('no record, or a revoked one, is ConsentRequired naming the wanted scopes', async () => {
    const s = await setup();
    expect(((await rejection(s.broker.accessToken(ALICE, 'corp', ['Sites.Read.All']))) as ConsentRequired).missingScopes).to.deep.eq(['Sites.Read.All']);
    const seeded = await s.seed();
    await s.store.markRevoked(ALICE, 'corp', 'invalid_grant', seeded.version);
    expect(await rejection(s.broker.accessToken(ALICE, 'corp'))).to.be.instanceOf(ConsentRequired);
  });

  it('a subject no longer linked to the identity removes the record', async () => {
    const s = await setup();
    await s.seed();
    const link = (await s.links.find('oidc:corp', 'sub-1'))!;
    await s.links.unlink(link.id);
    expect(await rejection(s.broker.accessToken(ALICE, 'corp'))).to.be.instanceOf(ConsentRequired);
    expect(await s.store.get(ALICE, 'corp')).to.eq(null);
  });

  it('Entra widens on refresh: a missing scope is asked for in the refresh grant', async () => {
    const s = await setup('entra');
    await s.seed();
    await s.broker.accessToken(ALICE, 'corp', ['Sites.Read.All']);
    expect(s.idp.requests.at(-1)!.form!.scope.split(' ')).to.include.members(['Files.ReadWrite', 'Sites.Read.All', 'offline_access']);
  });

  it('Google does not widen on refresh: a missing scope is ConsentRequired without a network call', async () => {
    const s = await setup('google');
    await s.seed();
    expect(await rejection(s.broker.accessToken(ALICE, 'corp', ['Sites.Read.All']))).to.be.instanceOf(ConsentRequired);
    expect(s.idp.count(s.idp.tokenUrl)).to.eq(0);
  });

  it('a scope outside access.scopes and incrementalScopes is refused as an argument error', async () => {
    const s = await setup();
    await s.seed();
    const err = await rejection(s.broker.accessToken(ALICE, 'corp', ['Mail.ReadWrite']));
    expect(err).not.to.be.instanceOf(ConsentRequired);
    expect((err as Error).name).to.eq('InvalidArgument');
  });

  it('the access token redacts itself', async () => {
    const s = await setup();
    await s.seed();
    const t = await s.broker.accessToken(ALICE, 'corp');
    expect(JSON.stringify(t)).not.to.contain('at-1');
    expect(inspect(t)).not.to.contain('at-1');
  });

  it('remove deletes and audits with the reason', async () => {
    const s = await setup();
    await s.seed();
    expect(await s.broker.remove(ALICE, 'corp', 'company.removed')).to.eq(1);
    expect(s.events.ofType('provider-token.remove')[0].reason).to.eq('company.removed');
  });
});

describe('authn-oidc: principalIdentity', () => {
  const user = { type: 'user', id: 'alice', authenticated: true, source: 'session', attributes: {} } as const;
  it('maps a user to itself and an agent to the user it acts for', () => {
    expect(principalIdentity(user)).to.deep.eq({ type: 'user', id: 'alice' });
    expect(principalIdentity({ type: 'agent', id: 'tok-1', authenticated: true, source: 'token', attributes: {}, onBehalfOf: user })).to.deep.eq({ type: 'user', id: 'alice' });
  });
  it('refuses impersonation, anonymous, service and missing principals', () => {
    const impersonated = { ...user, authn: { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date(), impersonator: { type: 'user', id: 'admin' } } } as const;
    for (const p of [impersonated, { ...user, type: 'anonymous' }, { ...user, type: 'service' }, undefined]) {
      expect(() => principalIdentity(p)).to.throw(ProviderTokensRefused);
    }
  });
});

function configurationOf(values: Record<string, unknown>): Class<Configuration> {
  const json = JSON.stringify(values);
  return class ProviderTokensTestConfiguration extends FrameworkConfiguration {
    constructor() {
      super();
      this.Env = 'test';
    }

    protected loadSources(): void {
      this.Sources = [];
    }

    protected onLoad(): unknown {
      return JSON.parse(json) as unknown;
    }
  };
}

function bind(child: IContainer, base: Class<unknown>, name: string, value: unknown): void {
  const factory = () => value;
  Object.defineProperty(factory, 'name', { value: name });
  child.register(factory).as(base);
}

describe('authn-oidc: ProviderTokens in a child container', function () {
  this.timeout(30000);
  const opened: IContainer[] = [];

  after(async () => {
    for (const c of opened) await c.dispose();
  });

  /** OIDC, its store, links and audit live in the child only, as in an app that boots authn per child container. */
  async function child(o: { access?: boolean; link?: boolean; provider?: string; publicOrigin?: string } = {}) {
    const name = o.provider ?? 'corp';
    const store = new MemoryProviderTokenStore();
    const links = new MemoryLinkStore();
    const c = DI.RootContainer.child();
    opened.push(c);
    for (const schema of [AUTHN_CONFIGURATION_SCHEMA, AUTHN_OIDC_CONFIGURATION_SCHEMA]) c.register(schema).asValue('__configurationSchema__');
    const provider = { issuer: FAKE_ISSUER, clientId: FAKE_CLIENT_ID, clientSecret: { secret: FAKE_CLIENT_SECRET }, ...(o.access === false ? {} : { access: { scopes: ['Files.ReadWrite'] } }) };
    c.register(configurationOf({ authn: { linking: { jit: false, byVerifiedEmail: false }, oidc: { providers: { [name]: provider } }, ...(o.publicOrigin ? { http: { publicOrigin: o.publicOrigin } } : {}) } })).as(Configuration);
    await c.resolve(Configuration);
    bind(c, IdentityStore, 'KitIdentityStore', new FakeIdentityStore());
    bind(c, IdentityLinkStore, 'KitIdentityLinkStore', links);
    bind(c, AuthnEventListener, 'KitEvents', new RecordingEventListener());
    bind(c, OidcHttpClient, 'KitIdp', new FakeIdp());
    bind(c, NonceStore, 'KitNonces', new MemoryNonceStore());
    bind(c, ProviderTokenStore, 'KitProviderTokens', store);
    if (o.link !== false) await links.link(ALICE, { provider: `oidc:${name}`, subject: 'sub-1' });
    const row = { identity: ALICE, provider: 'corp', subject: 'sub-1', accessToken: 'at-1', accessTokenExpiresAt: new Date(Date.now() + HOUR), refreshToken: 'rt-1', scopes: ['Files.ReadWrite'] };
    return { c, store, seed: () => store.save(row) };
  }

  it('reads OidcProviders, the store and the links of the container that resolves it', async () => {
    // a: linked, with a row. b: the same row, no link. d: no provider named corp.
    const a = await child();
    const b = await child({ link: false });
    const d = await child({ provider: 'drive' });
    await a.seed();
    await b.seed();
    await d.seed();
    const inA = await a.c.resolve(ProviderTokens);
    const inB = await b.c.resolve(ProviderTokens);
    expect(inA).not.to.eq(inB);
    expect((await inA.accessToken(ALICE, 'corp')).token).to.eq('at-1');
    const err = (await rejection(inB.accessToken(ALICE, 'corp'))) as ConsentRequired;
    expect(err).to.be.instanceOf(ConsentRequired);
    expect(err.consentUrl).to.eq('/auth/oidc/corp/consent?scopes=Files.ReadWrite');
    expect(await b.store.get(ALICE, 'corp')).to.eq(null);
    expect((await a.store.get(ALICE, 'corp'))!.accessToken).to.eq('at-1');
    expect(((await rejection((await d.c.resolve(ProviderTokens)).accessToken(ALICE, 'corp'))) as Error).name).to.eq('InvalidArgument');
  });

  it('builds an absolute consent URL with authn.http.publicOrigin', async () => {
    const { c } = await child({ publicOrigin: 'https://app.example.test' });
    expect((await c.resolve(ProviderTokens)).consentUrl('corp', ['Files.ReadWrite', 'Sites.Read.All'])).to.eq('https://app.example.test/auth/oidc/corp/consent?scopes=Files.ReadWrite%20Sites.Read.All');
  });

  it('without a provider that has an access block, every token call is an InvalidOperation', async () => {
    const { c } = await child({ access: false });
    const tokens = await c.resolve(ProviderTokens);
    expect(((await rejection(tokens.accessToken(ALICE, 'corp'))) as Error).name).to.eq('InvalidOperation');
  });
});
