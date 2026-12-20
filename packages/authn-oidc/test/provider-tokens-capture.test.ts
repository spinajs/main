import { expect } from 'chai';
import 'mocha';
import { inspect } from 'node:util';
import { MemoryNonceStore } from '@spinajs/authn';

import { OidcProvider } from '../src/provider.js';
import type { OidcTokenCapture } from '../src/provider.js';
import { offlineScopeOf } from '../src/contracts.js';
import { entraResourceOf } from '../src/entra.js';
import { CapturedTokenSet } from '../src/token/captured.js';
import { sessionBindingOf } from '../src/flow/cookie.js';
import { readOidcOptions } from './support/oidc-config.js';
import { A, ORGS, issuerOf, orgIdp } from './support/entra-orgs.js';
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FakeIdp } from './support/fake-idp.js';

const REDIRECT = 'https://app.example.test/auth/oidc/corp/callback';

async function providerWith(idp: FakeIdp, extra: Record<string, unknown>) {
  const options = readOidcOptions({ providers: { corp: { ...(extra.preset ? {} : { issuer: idp.issuer }), clientId: FAKE_CLIENT_ID, clientSecret: { secret: FAKE_CLIENT_SECRET }, ...extra } } }, 'production').providers.get('corp')!;
  return new OidcProvider(options, idp, new MemoryNonceStore(), false);
}

describe('authn-oidc: provider access and token capture', () => {
  it('a preset names its own offline scope', () => {
    expect(offlineScopeOf({ scope: 'offline.access' })).to.eq('offline.access');
    expect(offlineScopeOf('access-type')).to.eq(null);
    expect(offlineScopeOf('none')).to.eq(null);
  });

  it('reads the access block and adds offline_access and its scopes to the login', async () => {
    const idp = await FakeIdp.withSharedKeys();
    const p = await providerWith(idp, { access: { scopes: ['Files.ReadWrite'], incrementalScopes: ['Sites.Read.All'] } });
    expect(p.options.access).to.deep.eq({ scopes: ['Files.ReadWrite'], incrementalScopes: ['Sites.Read.All'], offline: { scope: 'offline_access' } });
    const { location } = await p.begin({ redirectUri: REDIRECT, mode: 'login', now: new Date() });
    expect(new URL(location).searchParams.get('scope')!.split(' ')).to.include.members(['openid', 'Files.ReadWrite', 'offline_access']);
    expect(new URL(location).searchParams.get('scope')).not.to.contain('Sites.Read.All');
  });

  it('a provider without access asks for nothing more and captures nothing', async () => {
    const idp = await FakeIdp.withSharedKeys();
    idp.grantScope = 'openid email';
    const p = await providerWith(idp, {});
    expect(p.options.access).to.eq(null);
    const { flow, location } = await p.begin({ redirectUri: REDIRECT, mode: 'login', now: new Date() });
    expect(new URL(location).searchParams.get('scope')).not.to.contain('offline_access');
    const capture: OidcTokenCapture = {};
    await p.complete(flow, idp.authorize(location, { claims: { sub: 'user-1' } }), new Date(), capture);
    expect(capture.tokens).to.eq(undefined);
  });

  it('captures refresh token, expiry, granted scopes and the mapped subject, redacted in JSON and inspect', async () => {
    const idp = await FakeIdp.withSharedKeys();
    idp.grantScope = 'openid Files.ReadWrite offline_access';
    const p = await providerWith(idp, { access: { scopes: ['Files.ReadWrite'] } });
    const { flow, location } = await p.begin({ redirectUri: REDIRECT, mode: 'login', now: new Date() });
    const capture: OidcTokenCapture = {};
    await p.complete(flow, idp.authorize(location, { claims: { sub: 'user-1' } }), new Date(), capture);
    const t = capture.tokens!;
    expect(t.subject).to.eq('user-1');
    expect(t.set.refreshToken).to.be.a('string');
    expect(t.set.expiresIn).to.eq(300);
    expect(t.set.scope).to.deep.eq(['openid', 'Files.ReadWrite', 'offline_access']);
    expect(JSON.stringify(capture)).not.to.contain(t.set.refreshToken!);
    expect(JSON.stringify(capture)).not.to.contain(t.set.accessToken);
    expect(inspect(capture, { depth: 5 })).not.to.contain(t.set.refreshToken!);
  });

  it('a captured set keeps its tokens out of a spread, Object.entries, structuredClone and an own-property walk', () => {
    const t = new CapturedTokenSet({ accessToken: 'secret-access', refreshToken: 'secret-refresh' }, 'user-1');
    const leaks = (v: unknown) => JSON.stringify(v).includes('secret-');
    expect(t.set.refreshToken).to.eq('secret-refresh');
    expect({
      spread: leaks({ ...t }),
      entries: leaks(Object.entries(t)),
      structuredClone: leaks(structuredClone({ tokens: t })),
      ownProperties: leaks(Object.fromEntries(Object.getOwnPropertyNames(t).map((k) => [k, Reflect.get(t, k)]))),
    }).to.deep.eq({ spread: false, entries: false, structuredClone: false, ownProperties: false });
  });

  it('google without access asks for no offline access', async () => {
    const p = await providerWith(new FakeIdp('https://accounts.google.com'), { preset: 'google' });
    const login = new URL((await p.begin({ redirectUri: REDIRECT, mode: 'login', now: new Date() })).location).searchParams;
    expect(login.get('access_type')).to.eq(null);
    expect(login.get('include_granted_scopes')).to.eq(null);
  });

  it('google asks for access_type=offline and include_granted_scopes, and prompt=consent only when told', async () => {
    const idp = new FakeIdp('https://accounts.google.com');
    const p = await providerWith(idp, { preset: 'google', access: { scopes: ['https://www.googleapis.com/auth/drive.file'] } });
    const login = new URL((await p.begin({ redirectUri: REDIRECT, mode: 'login', now: new Date() })).location).searchParams;
    expect(login.get('access_type')).to.eq('offline');
    expect(login.get('include_granted_scopes')).to.eq('true');
    expect(login.get('scope')).not.to.contain('offline_access');
    expect(login.get('prompt')).to.eq(null);
    const consent = new URL((await p.begin({ redirectUri: REDIRECT, mode: 'link', sessionHash: 'a'.repeat(64), consent: true, extraScopes: ['https://www.googleapis.com/auth/calendar.events'], now: new Date() })).location).searchParams;
    expect(consent.get('prompt')).to.eq('consent');
    expect(consent.get('scope')).to.contain('calendar.events');
    const reauth = new URL((await p.begin({ redirectUri: REDIRECT, mode: 'reauth', sessionHash: 'a'.repeat(64), consent: true, now: new Date() })).location).searchParams;
    expect(reauth.get('prompt')).to.eq('login');
  });

  it('an entra provider refuses access scopes of two resources, and takes Graph scopes in both spellings', () => {
    const entra = (access: Record<string, unknown>) => readOidcOptions({ providers: { corp: { preset: 'entra', tenant: '8f1d0000-0000-4000-8000-000000000001', clientId: 'c', clientSecret: { secret: 's' }, access } } }, 'production');
    expect(() => entra({ scopes: ['Files.ReadWrite', 'api://8f1d0000-0000-4000-8000-0000000000aa/orders.read'] }))
      .to.throw(/more than one resource/)
      .with.property('message')
      .that.does.not.contain('api://');
    expect(() => entra({ scopes: ['Files.ReadWrite'], incrementalScopes: ['https://outlook.office.com/IMAP.AccessAsUser.All'] })).to.throw(/more than one resource/);
    expect(entra({ scopes: ['Files.ReadWrite', 'https://graph.microsoft.com/Mail.Send'], incrementalScopes: ['Sites.Read.All'] }).providers.get('corp')!.access!.scopes).to.have.length(2);
  });

  it('an admin consent proof asks for no access scope and captures no token set', async () => {
    const idp = await orgIdp();
    idp.grantScope = 'openid profile Files.ReadWrite offline_access';
    idp.extraTokenUrls.add(`https://login.microsoftonline.com/${A}/oauth2/v2.0/token`);
    const p = await providerWith(idp, { ...ORGS, access: { scopes: ['Files.ReadWrite'] } });
    const begun = await p.begin({ redirectUri: REDIRECT, mode: 'admin-consent-proof', sessionHash: sessionBindingOf('raw-session-id'), tenant: A, extraScopes: ['Sites.Read.All'], consent: true, now: new Date() });
    const params = new URL(begun.location).searchParams;
    expect(params.get('scope')).to.eq('openid profile');
    expect(params.get('prompt')).to.eq(null);
    const capture: OidcTokenCapture = {};
    const query = idp.authorize(begun.location, { claims: { sub: 'p', oid: 'o', tid: A, iss: issuerOf(A) } }, { authorizationEndpoint: `https://login.microsoftonline.com/${A}/oauth2/v2.0/authorize` });
    await p.complete(begun.flow, query, new Date(), capture);
    expect(capture.tokens).to.eq(undefined);
  });

  it('entraResourceOf: a bare permission is Microsoft Graph, OIDC scopes belong to no resource', () => {
    expect(entraResourceOf('Files.Read')).to.eq('https://graph.microsoft.com');
    expect(entraResourceOf('https://graph.microsoft.com/Files.Read')).to.eq('https://graph.microsoft.com');
    expect(entraResourceOf('api://app-id/access_as_user')).to.eq('api://app-id');
    expect(entraResourceOf('offline_access')).to.eq(null);
    expect(entraResourceOf('openid')).to.eq(null);
  });
});
