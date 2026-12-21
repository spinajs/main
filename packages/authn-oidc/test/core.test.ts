/** The strategy under N1's real StrategyRegistry and DefaultAuthnService (merged after the lane started). */
import 'mocha';
import { expect } from 'chai';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DI } from '@spinajs/di';
import type { Class, IContainer } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { AUTHN_CONFIGURATION_SCHEMA, AuthenticationStrategy, AuthnEventListener, AuthnService, AuthnThrottle, DefaultAuthnService, DEFAULT_THROTTLE_PARAMS, IdentityLinkStore, IdentityStore, MemoryAuthnThrottle, MemoryNonceStore, MfaStep, NonceStore, PrincipalFactory, SessionIssuer, StrategyRegistry } from '@spinajs/authn';
import type { AuthenticationResult, AuthnLoginIdentifiedInput, Credentials, ExternalSubject, IdentityRef } from '@spinajs/authn';
import { ActionHook, DefaultHooks, Hooks } from '@spinajs/hooks';
import type { ActionPattern, BeforeContext } from '@spinajs/hooks';
import { FakeIdentityStore, FakeMfaStep, MemoryLinkStore, MemorySessionIssuer, RecordingEventListener, RecordingPrincipalFactory } from '@spinajs/authn-testing';

import { encodeFlow } from '../src/flow/cookie.js';
import { AUTHN_OIDC_CONFIGURATION_SCHEMA } from '../src/options/schema.js';
import { OidcHttpClient } from '../src/http/client.js';
import { OidcProviders, registerOidcStrategies } from '../src/providers.js';
import { OidcLogin } from '../src/login.js';
import { CoreOidcAccountLinks, OidcAccountLinks } from '../src/links.js';
import { OidcController } from '../src/controllers/OidcController.js';
import { ConfigOidcIssuerTenants, OidcIssuerTenants } from '../src/tenants.js';
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FAKE_ISSUER, FakeIdp } from './support/fake-idp.js';

const ORIGIN = 'https://app.example.test';

function configurationOf(values: Record<string, unknown>): Class<Configuration> {
  const json = JSON.stringify(values);
  return class CoreTestConfiguration extends FrameworkConfiguration {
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
  } as unknown as Class<Configuration>;
}

/** Registries find services by registration name, so each value goes in as a named factory. */
function bind(child: IContainer, base: Class<unknown>, name: string, value: unknown): void {
  const factory = { [name]: () => value }[name];
  child.register(factory).as(base);
}

interface Core {
  child: IContainer;
  service: AuthnService;
  idp: FakeIdp;
  identities: FakeIdentityStore;
  links: MemoryLinkStore;
  sessions: MemorySessionIssuer;
  events: RecordingEventListener;
  credentials(sub: string, extra?: Record<string, unknown>): Promise<Credentials>;
}

async function core(linking: { jit: boolean; byVerifiedEmail: boolean }, providerLinking: { jit?: boolean; byVerifiedEmail?: boolean } = {}, hooks: (sessions: MemorySessionIssuer) => readonly ActionHook[] = () => []): Promise<Core> {
  const idp = await FakeIdp.create(FAKE_ISSUER, ['RS256']);
  const identities = new FakeIdentityStore({ jit: linking.jit });
  const links = new MemoryLinkStore();
  const sessions = new MemorySessionIssuer();
  const step = new FakeMfaStep();
  const child = DI.RootContainer.child();
  // The provider defaults come from the schema.
  for (const schema of [AUTHN_CONFIGURATION_SCHEMA, AUTHN_OIDC_CONFIGURATION_SCHEMA]) child.register(schema).asValue('__configurationSchema__');
  child.register(
    configurationOf({
      authn: {
        strategies: [{ name: 'oidc:corp', service: 'oidc:corp' }],
        throttle: { service: 'MemoryAuthnThrottle' },
        mfa: { steps: [{ name: step.name, service: 'KitMfaStep' }] },
        linking,
        oidc: { providers: { corp: { issuer: FAKE_ISSUER, clientId: FAKE_CLIENT_ID, clientSecret: { secret: FAKE_CLIENT_SECRET }, linking: providerLinking } } },
      },
    }),
  ).as(Configuration);
  await child.resolve(Configuration);
  bind(child, AuthnThrottle, 'MemoryAuthnThrottle', new MemoryAuthnThrottle(DEFAULT_THROTTLE_PARAMS));
  bind(child, IdentityStore, 'KitIdentityStore', identities);
  bind(child, IdentityLinkStore, 'KitIdentityLinkStore', links);
  bind(child, SessionIssuer, 'KitSessionIssuer', sessions);
  bind(child, PrincipalFactory, 'KitPrincipalFactory', new RecordingPrincipalFactory());
  bind(child, MfaStep, 'KitMfaStep', step);
  const events = new RecordingEventListener();
  bind(child, AuthnEventListener, 'KitEvents', events);
  bind(child, OidcHttpClient, 'KitIdp', idp);
  bind(child, NonceStore, 'KitNonces', new MemoryNonceStore());
  registerOidcStrategies(['corp'], child);
  // The runner reads its hooks when it resolves, before the service that injects it.
  child.register(DefaultHooks).as(Hooks);
  hooks(sessions).forEach((h, i) => bind(child, ActionHook, `CoreActionHook${i}`, h));
  // Named here, so a factory another suite left in the root never stands in for the core service.
  child.register(DefaultAuthnService).as(AuthnService);
  const service = await child.resolve(AuthnService);
  const providers = await child.resolve(OidcProviders);
  const credentials = async (sub: string, extra: Record<string, unknown> = {}): Promise<Credentials> => {
    const { flow, location } = await providers.strategy('corp').provider.begin({ redirectUri: `${ORIGIN}/auth/oidc/corp/callback`, mode: 'login', now: new Date() });
    return { kind: 'external', provider: 'oidc:corp', payload: { flow: encodeFlow(flow), query: idp.authorize(location, { claims: { sub, ...extra } }) } };
  };
  return { child, service, idp, identities, links, sessions, events, credentials };
}

const ctx = () => ({ now: new Date(), purpose: 'login' as const, ip: '192.0.2.10' });
const statusOf = (r: AuthenticationResult) => (r.status === 'failure' ? `failure:${r.reason}` : r.status);

describe('authn-oidc under the core service', function () {
  this.timeout(30000);
  const opened: IContainer[] = [];
  const open = async (...a: Parameters<typeof core>) => {
    const c = await core(...a);
    opened.push(c.child);
    return c;
  };

  after(async () => {
    for (const c of opened) await c.dispose();
  });

  it('the registry lists the oidc:<name> service and picks it only for its own provider', async () => {
    const c = await open({ jit: false, byVerifiedEmail: false });
    const registry = await c.child.resolve(StrategyRegistry);
    expect(registry.strategies().map((s: AuthenticationStrategy) => s.name)).to.deep.eq(['oidc:corp']);
    expect(registry.candidates({ kind: 'external', provider: 'oidc:corp', payload: {} }).map((s: AuthenticationStrategy) => s.name)).to.deep.eq(['oidc:corp']);
    expect(registry.candidates({ kind: 'external', provider: 'oidc:other', payload: {} })).to.deep.eq([]);
  });

  it('a linked subject logs in; an unlinked one fails with not_linked', async () => {
    const c = await open({ jit: false, byVerifiedEmail: false });
    const alice = c.identities.add({ login: 'alice' });
    await c.links.link(alice, { provider: 'oidc:corp', subject: 'kc-1' });
    const ok = await c.service.authenticate(await c.credentials('kc-1'), ctx());
    expect(statusOf(ok), JSON.stringify(c.events.all())).to.eq('success');
    expect(ok.status === 'success' && ok.identity).to.deep.eq(alice);
    expect(statusOf(await c.service.authenticate(await c.credentials('kc-2'), ctx()))).to.eq('failure:not_linked');
  });

  for (const [label, global, own, expected] of [
    ['jit: global and provider on', { jit: true, byVerifiedEmail: false }, { jit: true }, 'success'],
    ['jit: global on, provider off', { jit: true, byVerifiedEmail: false }, {}, 'failure:not_linked'],
    ['jit: provider on, global off', { jit: false, byVerifiedEmail: false }, { jit: true }, 'failure:not_linked'],
  ] as const) {
    it(`provisions only with both switches (${label})`, async () => {
      const c = await open(global, own);
      expect(statusOf(await c.service.authenticate(await c.credentials('new-1', { email: 'new@example.test' }), ctx()))).to.eq(expected);
      expect(c.identities.calls.provision.length).to.eq(expected === 'success' ? 1 : 0);
    });
  }

  it('links by a verified email only to the stored email, never provisioning with the provider jit off', async () => {
    const c = await open({ jit: true, byVerifiedEmail: true }, { byVerifiedEmail: true });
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
      constructor(private readonly sessions: MemorySessionIssuer) {
        super();
      }
      async before(ctx: BeforeContext<'authn.login.identified'>): Promise<void> {
        const input: AuthnLoginIdentifiedInput = ctx.input;
        calls.push([input.identity, input.external, (await this.sessions.storage.storedKeys()).length]);
      }
    }
    const c = await open({ jit: false, byVerifiedEmail: false }, {}, (sessions) => [new CoreHook(sessions)]);
    const alice = c.identities.add({ login: 'alice' });
    await c.links.link(alice, { provider: 'oidc:corp', subject: 'kc-1' });
    const providers = await c.child.resolve(OidcProviders);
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
    const c = await open({ jit: false, byVerifiedEmail: false });
    class Probe extends OidcController {
      public flow$(): Promise<OidcLogin> {
        return this.login();
      }
    }
    const controller = await c.child.resolve(Probe);
    const [first, second] = await Promise.all([controller.flow$(), controller.flow$()]);
    expect(first).to.eq(second);
    expect(await controller.flow$()).to.eq(first);
    expect((first as unknown as { d: { service: AuthnService } }).d.service).to.eq(c.service);
  });

  it("links and refuses to unlink the last credential through the core's AccountLinkService", async () => {
    const c = await open({ jit: false, byVerifiedEmail: false });
    c.child.register(CoreOidcAccountLinks).as(OidcAccountLinks);
    const linker = await c.child.resolve(OidcAccountLinks);
    expect(linker).to.be.instanceOf(CoreOidcAccountLinks);
    const alice = c.identities.add({ login: 'alice' });
    const session = await c.sessions.issue(alice, { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date() });
    const providers = await c.child.resolve(OidcProviders);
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

  it('ConfigOidcIssuerTenants is one per container and reads the authn.oidc of its own container', async () => {
    const TENANT = '72f988bf-86f1-41af-91ab-2d7cd011db47';
    const OTHER = '00000000-0000-4000-8000-000000000000';
    const boot = async (tenant: string): Promise<IContainer> => {
      const child = DI.RootContainer.child();
      opened.push(child);
      child.register(AUTHN_OIDC_CONFIGURATION_SCHEMA).asValue('__configurationSchema__');
      child.register(configurationOf({ authn: { oidc: { providers: { corp: { preset: 'entra', tenant, clientId: FAKE_CLIENT_ID, clientSecret: { secret: FAKE_CLIENT_SECRET } } } } } })).as(Configuration);
      await child.resolve(Configuration);
      return child;
    };
    const a = await (await boot(TENANT)).resolve(OidcIssuerTenants);
    const b = await (await boot(OTHER)).resolve(OidcIssuerTenants);
    expect(a).to.be.instanceOf(ConfigOidcIssuerTenants);
    expect(a).to.not.eq(b);
    expect(await a.allows('corp', TENANT)).to.eq(true);
    expect(await b.allows('corp', TENANT)).to.eq(false);
    expect(await b.allows('corp', OTHER)).to.eq(true);
  });

  // For entra a foreign tid already fails the issuer check before K1 is asked, so only "admits its own" fails when a
  // container's OidcProviders gets another container's OidcIssuerTenants.
  it("the strategies of each container's OidcProviders ask the OidcIssuerTenants of that container", async () => {
    const TENANT = '72f988bf-86f1-41af-91ab-2d7cd011db47';
    const OTHER = '00000000-0000-4000-8000-000000000000';
    const OID = '00000000-0000-0000-66f3-3332eca7ea81';
    const discovery = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'discovery', 'entra.json'), 'utf8');
    const boot = async (tenant: string) => {
      const doc = JSON.parse(discovery.replaceAll(TENANT, tenant)) as Record<string, unknown>;
      const idp = new FakeIdp(doc.issuer as string);
      idp.keys.push(...(await FakeIdp.withSharedKeys()).keys);
      idp.discovery = doc;
      const links = new MemoryLinkStore();
      const child = DI.RootContainer.child();
      opened.push(child);
      child.register(AUTHN_OIDC_CONFIGURATION_SCHEMA).asValue('__configurationSchema__');
      child.register(configurationOf({ authn: { oidc: { providers: { corp: { preset: 'entra', tenant, clientId: FAKE_CLIENT_ID, clientSecret: { secret: FAKE_CLIENT_SECRET } } } } } })).as(Configuration);
      await child.resolve(Configuration);
      bind(child, OidcHttpClient, 'KitIdp', idp);
      bind(child, NonceStore, 'KitNonces', new MemoryNonceStore());
      bind(child, IdentityLinkStore, 'KitIdentityLinkStore', links);
      const strategy = (await child.resolve(OidcProviders)).strategy('corp');
      await links.link({ type: 'user', id: `user-of-${tenant}` }, { provider: 'oidc:corp', subject: `${tenant}:${OID}` });
      return async (tid: string) => {
        const { flow, location } = await strategy.provider.begin({ redirectUri: `${ORIGIN}/auth/oidc/corp/callback`, mode: 'login', now: new Date() });
        const query = idp.authorize(location, { claims: { sub: 'p-1', oid: OID, tid } });
        return strategy.verify({ kind: 'external', provider: 'oidc:corp', payload: { flow: encodeFlow(flow), query } }, ctx());
      };
    };
    const a = await boot(TENANT);
    const b = await boot(OTHER);
    expect((await a(TENANT)).ok).to.eq(true);
    expect((await b(OTHER)).ok).to.eq(true);
    expect((await a(OTHER)).ok).to.eq(false);
    expect((await b(TENANT)).ok).to.eq(false);
  });
});
