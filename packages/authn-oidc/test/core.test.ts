/** The strategy under N1's real StrategyRegistry and DefaultAuthnService (merged after the lane started). */
import 'mocha';
import { expect } from 'chai';
import { AuthenticationStrategy, AuthnService, MemoryNonceStore, NonceStore, StrategyRegistry } from '@spinajs/authn';
import type { AuthenticationResult, AuthnLoginIdentifiedInput, Credentials, ExternalSubject, IdentityRef } from '@spinajs/authn';
import { ActionHook } from '@spinajs/hooks';
import type { ActionPattern, BeforeContext } from '@spinajs/hooks';
import { FakeIdentityStore, FakeMfaStep, MemoryLinkStore } from '@spinajs/authn-testing';
import { createTestAuthn } from '@spinajs/authn-testing/core';
import type { TestAuthn } from '@spinajs/authn-testing/core';

import { encodeFlow } from '../src/flow/cookie.js';
import { OidcHttpClient } from '../src/http/client.js';
import { OidcProviders, registerOidcStrategies } from '../src/providers.js';
import { OidcLogin } from '../src/login.js';
import { CoreOidcAccountLinks, OidcAccountLinks } from '../src/links.js';
import { OidcController } from '../src/controllers/OidcController.js';
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FAKE_ISSUER, FakeIdp } from './support/fake-idp.js';
import { createTestApp, disposeTestApps } from '@spinajs/testing';

const ORIGIN = 'https://app.example.test';

interface Core extends TestAuthn {
  readonly idp: FakeIdp;
  readonly identities: FakeIdentityStore;
  readonly links: MemoryLinkStore;
  credentials(sub: string, extra?: Record<string, unknown>): Promise<Credentials>;
}

async function core(linking: { jit: boolean; byVerifiedEmail: boolean }, providerLinking: { jit?: boolean; byVerifiedEmail?: boolean } = {}, hook?: ActionHook): Promise<Core> {
  const idp = await FakeIdp.create(FAKE_ISSUER, ['RS256']);
  const identities = new FakeIdentityStore({ jit: linking.jit });
  const links = new MemoryLinkStore();
  const authn = await createTestAuthn({
    identities,
    links,
    strategies: [{ name: 'oidc:corp', service: 'oidc:corp' }],
    steps: [new FakeMfaStep()],
    config: {
      authn: {
        linking,
        oidc: { providers: { corp: { issuer: FAKE_ISSUER, clientId: FAKE_CLIENT_ID, clientSecret: { secret: FAKE_CLIENT_SECRET }, linking: providerLinking } } },
      },
    },
    register: (container) => {
      container.register(() => idp).as(OidcHttpClient);
      container.register(MemoryNonceStore).as(NonceStore);
      registerOidcStrategies(['corp'], container);
      if (hook) container.register(() => hook).as(ActionHook);
    },
  });
  const providers = await authn.container.resolve(OidcProviders);
  const credentials = async (sub: string, extra: Record<string, unknown> = {}): Promise<Credentials> => {
    const { flow, location } = await providers.strategy('corp').provider.begin({ redirectUri: `${ORIGIN}/auth/oidc/corp/callback`, mode: 'login', now: new Date() });
    return { kind: 'external', provider: 'oidc:corp', payload: { flow: encodeFlow(flow), query: idp.authorize(location, { claims: { sub, ...extra } }) } };
  };
  return { ...authn, idp, identities, links, credentials };
}

const ctx = () => ({ now: new Date(), purpose: 'login' as const, ip: '192.0.2.10' });
const statusOf = (r: AuthenticationResult) => (r.status === 'failure' ? `failure:${r.reason}` : r.status);

describe('authn-oidc under the core service', function () {
  this.timeout(30000);
  // DataValidator, which the controller takes, is a singleton: it reads the root container's Configuration.
  before(async () => {
    await createTestApp({ bootstrap: false, config: {} });
  });
  after(disposeTestApps);

  it('the registry lists the oidc:<name> service and picks it only for its own provider', async () => {
    const c = await core({ jit: false, byVerifiedEmail: false });
    const registry = await c.container.resolve(StrategyRegistry);
    expect(registry.strategies().map((s: AuthenticationStrategy) => s.name)).to.deep.eq(['oidc:corp']);
    expect(registry.candidates({ kind: 'external', provider: 'oidc:corp', payload: {} }).map((s: AuthenticationStrategy) => s.name)).to.deep.eq(['oidc:corp']);
    expect(registry.candidates({ kind: 'external', provider: 'oidc:other', payload: {} })).to.deep.eq([]);
  });

  it('a linked subject logs in; an unlinked one fails with not_linked', async () => {
    const c = await core({ jit: false, byVerifiedEmail: false });
    const alice = c.identities.add({ login: 'alice' });
    await c.links.link(alice, { provider: 'oidc:corp', subject: 'kc-1' });
    const ok = await c.service.authenticate(await c.credentials('kc-1'), ctx());
    expect(statusOf(ok), JSON.stringify(c.events.all())).to.eq('success');
    expect(ok.status === 'success' && ok.identity).to.deep.eq(alice);
    expect(statusOf(await c.service.authenticate(await c.credentials('kc-2'), ctx()))).to.eq('failure:not_linked');
  });

  it('the audit tells an unreachable provider from a refused login; the caller gets one reason', async () => {
    const c = await core({ jit: false, byVerifiedEmail: false });
    const credentials = await c.credentials('kc-1');
    c.idp.fail(c.idp.tokenUrl, new TypeError('fetch failed'));
    expect(statusOf(await c.service.authenticate(credentials, ctx()))).to.eq('failure:invalid_credentials');
    expect(c.events.all().at(-1)).to.deep.include({ type: 'login', outcome: 'failure', reason: 'strategy_error', strategy: 'oidc:corp', data: { error: 'TypeError' } });
    c.idp.restore(c.idp.tokenUrl);
    await c.service.authenticate(credentials, ctx());
    expect(c.events.all().at(-1)).to.deep.include({ type: 'login', outcome: 'failure', reason: 'invalid_credentials' });
  });

  for (const [label, global, own, expected] of [
    ['jit: global and provider on', { jit: true, byVerifiedEmail: false }, { jit: true }, 'success'],
    ['jit: global on, provider off', { jit: true, byVerifiedEmail: false }, {}, 'failure:not_linked'],
    ['jit: provider on, global off', { jit: false, byVerifiedEmail: false }, { jit: true }, 'failure:not_linked'],
  ] as const) {
    it(`provisions only with both switches (${label})`, async () => {
      const c = await core(global, own);
      expect(statusOf(await c.service.authenticate(await c.credentials('new-1', { email: 'new@example.test' }), ctx()))).to.eq(expected);
      expect(c.identities.calls.provision.length).to.eq(expected === 'success' ? 1 : 0);
    });
  }

  it('links by a verified email only to the stored email, never provisioning with the provider jit off', async () => {
    const c = await core({ jit: true, byVerifiedEmail: true }, { byVerifiedEmail: true });
    const alice = c.identities.add({ login: 'alice', email: 'alice@example.test' });
    c.identities.add({ login: 'bob@example.test', email: 'bob-real@example.test' });
    const byEmail = await c.service.authenticate(await c.credentials('e-1', { email: 'alice@example.test', email_verified: true }), ctx());
    expect(byEmail.status === 'success' && byEmail.identity).to.deep.eq(alice);
    // A login name that looks like the email is not the stored email.
    expect(statusOf(await c.service.authenticate(await c.credentials('e-2', { email: 'bob@example.test', email_verified: true }), ctx()))).to.eq('failure:not_linked');
    expect(c.identities.calls.provision).to.have.length(0);
  });

  it('the core runs authn.login.identified with the mapped subject before the login route gets the session', async () => {
    const calls: [IdentityRef, ExternalSubject | undefined, number][] = [];
    class CoreHook extends ActionHook<'authn.login.identified'> {
      readonly actions: readonly ActionPattern[] = ['authn.login.identified'];
      async before(ctx: BeforeContext<'authn.login.identified'>): Promise<void> {
        const input: AuthnLoginIdentifiedInput = ctx.input;
        calls.push([input.identity, input.external, (await c.sessionStorage.storedKeys()).length]);
      }
    }
    const c = await core({ jit: false, byVerifiedEmail: false }, {}, new CoreHook());
    const alice = c.identities.add({ login: 'alice' });
    await c.links.link(alice, { provider: 'oidc:corp', subject: 'kc-1' });
    const providers = await c.container.resolve(OidcProviders);
    const login = new OidcLogin({
      strategies: providers.strategies(),
      service: c.service,
      sessions: c.sessions,
      redirects: { success: '/', failure: '/' },
      env: 'test',
      sessionCookie: (h) => ({ Name: 'ssid', Value: h.id, Options: {} }),
      callbackPath: (p) => `/auth/oidc/${p}/callback`,
    });
    const begun = await login.begin('corp', { origin: ORIGIN, cookies: {}, query: {}, navigation: false, ctx: ctx() });
    const query = c.idp.authorize(begun.location!, { claims: { sub: 'kc-1', groups: ['eng'] } });
    const done = await login.callback('corp', { origin: ORIGIN, cookies: { 'spinajs-oidc': begun.cookies[0].Value }, query, navigation: false, ctx: ctx() });
    expect(done.status).to.eq(303);
    expect(calls).to.have.length(1);
    expect(calls[0][0]).to.deep.eq(alice);
    expect(calls[0][1]).to.deep.include({ provider: 'oidc:corp', subject: 'kc-1' });
    expect((calls[0][1]?.claims as { groups?: string[] }).groups).to.deep.eq(['eng']);
    expect(calls[0][2]).to.eq(0, 'no session exists while the hook runs');
  });

  it('OidcController builds its OidcLogin once, with the AuthnService of the container that resolves it', async () => {
    const c = await core({ jit: false, byVerifiedEmail: false });
    class Probe extends OidcController {
      public flow$(): Promise<OidcLogin> {
        return this.login();
      }
    }
    const controller = await c.container.resolve(Probe);
    const [first, second] = await Promise.all([controller.flow$(), controller.flow$()]);
    expect(first).to.eq(second);
    expect(await controller.flow$()).to.eq(first);
    expect((first as unknown as { d: { service: AuthnService } }).d.service).to.eq(c.service);
  });

  it("links and refuses to unlink the last credential through the core's AccountLinkService", async () => {
    const c = await core({ jit: false, byVerifiedEmail: false });
    c.container.register(CoreOidcAccountLinks).as(OidcAccountLinks);
    const linker = await c.container.resolve(OidcAccountLinks);
    expect(linker).to.be.instanceOf(CoreOidcAccountLinks);
    const alice = c.identities.add({ login: 'alice' });
    const session = await c.sessions.issue(alice, { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date() });
    const providers = await c.container.resolve(OidcProviders);
    const login = new OidcLogin({
      strategies: providers.strategies(),
      service: c.service,
      sessions: c.sessions,
      redirects: { success: '/', failure: '/' },
      env: 'test',
      sessionCookie: (h) => ({ Name: 'ssid', Value: h.id, Options: {} }),
      callbackPath: (p) => `/auth/oidc/${p}/callback`,
      linker,
      links: c.links,
    });
    const req = (query: Record<string, unknown> = {}, cookies: Record<string, string> = {}) => ({ origin: ORIGIN, cookies, query, navigation: false, ctx: ctx(), session });
    const begun = await login.beginLink('corp', req());
    expect(begun.status).to.eq(302);
    const query = c.idp.authorize(begun.location!, { claims: { sub: 'kc-9' } });
    const done = await login.callback('corp', req(query, { 'spinajs-oidc': begun.cookies[0].Value }));
    expect(done.status).to.eq(303);
    expect((await c.links.find('oidc:corp', 'kc-9'))?.identity).to.deep.eq(alice);
    expect((await login.unlink('corp', req())).status).to.eq(403);
    expect(await c.links.find('oidc:corp', 'kc-9')).to.not.eq(null);
  });
});
