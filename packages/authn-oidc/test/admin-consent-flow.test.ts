import 'mocha';
import { expect } from 'chai';
import type { Credentials } from '@spinajs/authn/contracts';

import { decodeFlow, encodeFlow, flowSecrets, newFlow, sessionBindingOf } from '../src/flow/cookie.js';
import { ENTRA_ADMIN_CONSENT_ROLES, entraAdminConsentEndpoint, entraTenantEndpoint, isEntraDirectoryAdmin } from '../src/entra.js';
import { ENTRA_CONSUMER_TENANT } from '../src/presets.js';
import { A, B, DOC, ORGS, issuerOf, orgIdp } from './support/entra-orgs.js';
import { world } from './support/world.js';

const GLOBAL_ADMIN = '62e90394-69f5-4237-9190-012177145e10';
const REDIRECT = 'https://app.example.test/auth/oidc/corp/admin-consent/callback';
const HASH = sessionBindingOf('raw-session-id');
const SCOPES = ['https://graph.microsoft.com/.default'];
const tokenUrlOf = (tid: string): string => `https://login.microsoftonline.com/${tid}/oauth2/v2.0/token`;

// `orgIdp` publishes keys that name their issuer by default: the proof leg validates its ID token under the tenant issuer rule (Task 4).
async function orgWorld(provider: Record<string, unknown> = ORGS, keyIssuer?: string) {
  return world({ idp: await orgIdp(keyIssuer), provider });
}

async function consentFlow(w: Awaited<ReturnType<typeof orgWorld>>) {
  const { flow, location } = await w.provider.beginAdminConsent({ redirectUri: REDIRECT, returnTo: '/settings', sessionHash: HASH, scopes: SCOPES, now: new Date() });
  return { flow, location: new URL(location) };
}

// The message of the refusal, so each test fails when the check it names is gone and another one throws instead.
const refusal = (p: Promise<unknown>): Promise<string | null> =>
  p.then(
    () => null,
    (e: Error) => e.message,
  );

describe('authn-oidc: admin consent primitives', function () {
  this.timeout(20000);

  describe('the flow cookie', () => {
    const base = { provider: 'corp', redirectUri: REDIRECT, now: new Date() };
    it('carries a session binding in both admin consent modes and the claimed tenant in the proof mode', () => {
      const consent = newFlow({ ...base, mode: 'admin-consent', sessionHash: HASH, returnTo: '/settings' });
      expect(decodeFlow(encodeFlow(consent))).to.deep.eq(consent);
      const proof = newFlow({ ...base, mode: 'admin-consent-proof', sessionHash: HASH, tenant: A });
      expect(decodeFlow(encodeFlow(proof))).to.deep.include({ m: 'admin-consent-proof', x: A });
    });

    it('refuses a proof without a tenant, a tenant outside the proof mode, a non-GUID tenant and a consent without a session', () => {
      const forged = (f: Record<string, unknown>) => decodeFlow(Buffer.from(JSON.stringify(f), 'utf8').toString('base64url'));
      const ok: Record<string, unknown> = { ...newFlow({ ...base, mode: 'admin-consent-proof', sessionHash: HASH, tenant: A }) };
      expect(forged({ ...ok, x: undefined })).to.eq(null);
      expect(forged({ ...ok, m: 'admin-consent' })).to.eq(null);
      expect(forged({ ...ok, x: A.toUpperCase() })).to.eq(null);
      expect(forged({ ...ok, m: 'login', h: undefined })).to.eq(null);
      expect(forged({ ...ok, m: 'admin-consent', x: undefined, h: undefined })).to.eq(null);
    });
  });

  describe('Entra endpoints and the administrator check', () => {
    it('entraTenantEndpoint replaces the organizations segment with the tenant', () => {
      expect(entraTenantEndpoint('https://login.microsoftonline.com/organizations/oauth2/v2.0/token', A)).to.eq(`https://login.microsoftonline.com/${A}/oauth2/v2.0/token`);
      expect(() => entraTenantEndpoint(`https://login.microsoftonline.com/${B}/oauth2/v2.0/token`, A)).to.throw();
      expect(() => entraTenantEndpoint('https://login.microsoftonline.com/organizations/oauth2/v2.0/token', 'common')).to.throw();
    });

    it('entraAdminConsentEndpoint is the v2 adminconsent endpoint of organizations', () => {
      expect(entraAdminConsentEndpoint(DOC.authorization_endpoint as string)).to.eq('https://login.microsoftonline.com/organizations/v2.0/adminconsent');
    });

    it('isEntraDirectoryAdmin needs a home member of the tenant holding a listed role', () => {
      const raw = (over: Record<string, unknown> = {}) => ({ tid: A, iss: issuerOf(A), wids: [GLOBAL_ADMIN], ...over });
      expect(ENTRA_ADMIN_CONSENT_ROLES).to.include(GLOBAL_ADMIN);
      expect(isEntraDirectoryAdmin(raw(), ENTRA_ADMIN_CONSENT_ROLES, A)).to.eq(true);
      expect(isEntraDirectoryAdmin(raw({ idp: issuerOf(A) }), ENTRA_ADMIN_CONSENT_ROLES, A)).to.eq(true);
      expect(isEntraDirectoryAdmin(raw({ idp: `https://sts.windows.net/${A}/` }), ENTRA_ADMIN_CONSENT_ROLES, A)).to.eq(true);
      expect(isEntraDirectoryAdmin(raw({ idp: `https://sts.windows.net/${B}/` }), ENTRA_ADMIN_CONSENT_ROLES, A)).to.eq(false);
      expect(isEntraDirectoryAdmin(raw({ wids: ['b79fbf4d-3ef9-4689-8143-76b194e85509'] }), ENTRA_ADMIN_CONSENT_ROLES, A)).to.eq(false);
      expect(isEntraDirectoryAdmin(raw({ wids: undefined }), ENTRA_ADMIN_CONSENT_ROLES, A)).to.eq(false);
      expect(isEntraDirectoryAdmin(raw(), ENTRA_ADMIN_CONSENT_ROLES, B)).to.eq(false);
    });
  });

  describe('leg 1: the admin consent request and answer', () => {
    it('sends client_id, scope, redirect_uri and state to the organizations adminconsent endpoint', async () => {
      const w = await orgWorld();
      const { flow, location } = await consentFlow(w);
      expect(location.origin + location.pathname).to.eq('https://login.microsoftonline.com/organizations/v2.0/adminconsent');
      expect(Object.fromEntries(location.searchParams)).to.deep.eq({ client_id: w.options.clientId, scope: 'https://graph.microsoft.com/.default', redirect_uri: REDIRECT, state: flowSecrets(flow).state });
      expect(flow).to.deep.include({ m: 'admin-consent', h: HASH, r: '/settings', u: REDIRECT });
    });

    it('a single-tenant provider cannot start or answer an admin consent', async () => {
      const w = await orgWorld({ preset: 'entra', tenant: A });
      expect(await refusal(w.provider.beginAdminConsent({ redirectUri: REDIRECT, sessionHash: HASH, scopes: SCOPES, now: new Date() }))).to.match(/admin consent needs a multi-tenant provider$/);
      const flow = newFlow({ provider: 'corp', redirectUri: REDIRECT, mode: 'admin-consent', sessionHash: HASH, now: new Date() });
      expect(await refusal(w.provider.adminConsentAnswer(flow, { admin_consent: 'True', tenant: A, state: flowSecrets(flow).state }, new Date()))).to.match(/admin consent refused: needs a multi-tenant provider$/);
    });

    it('answers the claimed tenant, lower-cased, once', async () => {
      const w = await orgWorld();
      const { flow } = await consentFlow(w);
      const state = flowSecrets(flow).state;
      expect(await w.provider.adminConsentAnswer(flow, { admin_consent: 'True', tenant: B.toUpperCase(), state }, new Date())).to.eq(B);
      expect(await refusal(w.provider.adminConsentAnswer(flow, { admin_consent: 'True', tenant: B, state }, new Date()))).to.match(/refused: state already used$/);
    });

    for (const [what, query, reason] of [
      ['an error', { admin_consent: 'True', tenant: A, error: 'access_denied' }, /refused: the provider answered an error$/],
      ['no admin_consent', { tenant: A }, /refused: consent not granted$/],
      ['the consumer tenant', { admin_consent: 'True', tenant: ENTRA_CONSUMER_TENANT }, /refused: tenant$/],
      ['a tenant that is not a GUID', { admin_consent: 'True', tenant: 'contoso.com' }, /refused: tenant$/],
    ] as const) {
      it(`refuses ${what}`, async () => {
        const w = await orgWorld();
        const { flow } = await consentFlow(w);
        expect(await refusal(w.provider.adminConsentAnswer(flow, { ...query, state: flowSecrets(flow).state }, new Date()))).to.match(reason);
      });
    }

    it('refuses a wrong state and a flow of another mode', async () => {
      const w = await orgWorld();
      const { flow } = await consentFlow(w);
      expect(await refusal(w.provider.adminConsentAnswer(flow, { admin_consent: 'True', tenant: A, state: 'x' }, new Date()))).to.match(/refused: state$/);
      const login = (await w.provider.begin({ redirectUri: REDIRECT, mode: 'login', now: new Date() })).flow;
      expect(await refusal(w.provider.adminConsentAnswer(login, { admin_consent: 'True', tenant: A, state: flowSecrets(login).state }, new Date()))).to.match(/refused: not an admin consent flow$/);
    });
  });

  describe('leg 2: the proof sign-in at the claimed tenant', () => {
    async function proof(w: Awaited<ReturnType<typeof orgWorld>>, claimed: string, claims: Record<string, unknown>) {
      const { flow, location } = await w.provider.begin({ redirectUri: REDIRECT, mode: 'admin-consent-proof', sessionHash: HASH, tenant: claimed, returnTo: '/settings', now: new Date() });
      w.idp.extraTokenUrls.add(tokenUrlOf(claimed));
      const query = w.idp.authorize(location, { claims }, { authorizationEndpoint: `https://login.microsoftonline.com/${claimed}/oauth2/v2.0/authorize` });
      return { flow, location: new URL(location), query };
    }

    it('signs in at the tenant with openid profile, nonce and PKCE, and exchanges the code at the tenant', async () => {
      const w = await orgWorld();
      const { flow, location, query } = await proof(w, B, { sub: 'p', oid: 'o', tid: B, iss: issuerOf(B), wids: [GLOBAL_ADMIN] });
      expect(location.searchParams.get('scope')).to.eq('openid profile');
      expect(location.searchParams.get('redirect_uri')).to.eq(REDIRECT);
      expect(location.searchParams.get('code_challenge_method')).to.eq('S256');
      expect(location.searchParams.get('nonce')).to.not.eq(null);
      const external = await w.provider.complete(flow, query, new Date());
      expect(external.subject).to.eq(`${B}:o`);
      expect(w.idp.count(tokenUrlOf(B))).to.eq(1);
    });

    it('begin refuses an admin consent mode, a single-tenant provider, a missing or non-GUID tenant and a missing session binding', async () => {
      const w = await orgWorld();
      const now = new Date();
      const begin = (input: { tenant?: string; sessionHash?: string }) => refusal(w.provider.begin({ redirectUri: REDIRECT, mode: 'admin-consent-proof', now, ...input }));
      expect(await refusal(w.provider.begin({ redirectUri: REDIRECT, mode: 'admin-consent', sessionHash: HASH, now }))).to.match(/an admin consent starts with beginAdminConsent$/);
      expect(await begin({ sessionHash: HASH })).to.match(/an admin consent proof needs a tenant id$/);
      expect(await begin({ sessionHash: HASH, tenant: 'contoso.com' })).to.match(/an admin consent proof needs a tenant id$/);
      expect(await begin({ sessionHash: HASH, tenant: A.toUpperCase() })).to.match(/an admin consent proof needs a tenant id$/);
      expect(await begin({ tenant: A })).to.match(/an admin consent proof needs the session binding$/);
      const single = await orgWorld({ preset: 'entra', tenant: A });
      expect(await refusal(single.provider.begin({ redirectUri: REDIRECT, mode: 'admin-consent-proof', sessionHash: HASH, tenant: A, now }))).to.match(/an admin consent proof needs a multi-tenant provider$/);
    });

    it('refuses an ID token of another tenant than the claimed one', async () => {
      const w = await orgWorld();
      const { flow, query } = await proof(w, B, { sub: 'p', oid: 'o', tid: A, iss: issuerOf(A) });
      expect(await refusal(w.provider.complete(flow, query, new Date()))).to.match(/callback refused: the tenant is not the consented one$/);
    });

    it('refuses a proof signed by a key whose issuer names another tenant', async () => {
      const w = await orgWorld(undefined, issuerOf(A));
      const { flow, query } = await proof(w, B, { sub: 'p', oid: 'o', tid: B, iss: issuerOf(B), wids: [GLOBAL_ADMIN] });
      expect(await refusal(w.provider.complete(flow, query, new Date()))).to.match(/signing key issuer$/);
    });

    it('a proof flow never logs in through the login callback', async () => {
      const w = await orgWorld();
      const { flow, query } = await proof(w, A, { sub: 'p', oid: 'o', tid: A, iss: issuerOf(A) });
      const credentials: Credentials = { kind: 'external', provider: 'oidc:corp', payload: { flow: encodeFlow(flow), query } };
      expect(await w.strategy.verify(credentials, w.ctx())).to.deep.eq({ ok: false, reason: 'invalid_credentials' });
      expect(w.idp.count(tokenUrlOf(A))).to.eq(0);
    });

    it('complete refuses a leg-1 flow', async () => {
      const w = await orgWorld();
      const { flow } = await consentFlow(w);
      expect(await refusal(w.provider.complete(flow, { code: 'c', state: flowSecrets(flow).state }, new Date()))).to.match(/callback refused: an admin consent answer carries no code$/);
      expect(w.idp.count(w.idp.tokenUrl)).to.eq(0);
    });
  });
});
