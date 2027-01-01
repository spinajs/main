/** The strategy under N1's real StrategyRegistry and DefaultAuthnService (merged after the lane started). */
import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import type { Class, IContainer } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { AUTHN_CONFIGURATION_SCHEMA, AuthenticationStrategy, AuthnEventListener, AuthnService, AuthnThrottle, DefaultAuthnService, DEFAULT_THROTTLE_PARAMS, IdentityLinkStore, IdentityStore, MemoryAuthnThrottle, MemoryNonceStore, MfaStep, NonceStore, PrincipalFactory, SessionIssuer, StrategyRegistry } from '@spinajs/authn';
import { AUTHN_SESSION_CONFIGURATION_SCHEMA } from '@spinajs/authn-session';
import type { AuthenticationResult, AuthnLoginIdentifiedInput, Credentials, ExternalSubject, IdentityRef } from '@spinajs/authn';
import { ActionHook, DefaultHooks, Hooks } from '@spinajs/hooks';
import type { ActionPattern, BeforeContext } from '@spinajs/hooks';
import { refusingHook } from '@spinajs/hooks/testing';
import { FakeIdentityStore, FakeMfaStep, MemoryLinkStore, MemorySessionIssuer, RecordingEventListener, RecordingPrincipalFactory } from '@spinajs/authn-testing';

import { encodeFlow } from '../src/flow/cookie.js';
import { AUTHN_OIDC_CONFIGURATION_SCHEMA } from '../src/options/schema.js';
import { OidcHttpClient } from '../src/http/client.js';
import { OidcProviders, registerOidcStrategies } from '../src/providers.js';
import { OidcLogin } from '../src/login.js';
import { OidcController } from '../src/controllers/OidcController.js';
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FAKE_ISSUER, FakeIdp } from './support/fake-idp.js';
import { locationOf } from './support/responses.js';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';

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
  for (const schema of [AUTHN_CONFIGURATION_SCHEMA, AUTHN_SESSION_CONFIGURATION_SCHEMA, AUTHN_OIDC_CONFIGURATION_SCHEMA]) child.register(schema).asValue('__configurationSchema__');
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
  // DataValidator, which the controller takes, is a singleton: it reads the root container's Configuration.
  let root: TestApp;
  before(async () => (root = await createTestApp({ bootstrap: false, config: {} })));
  after(() => root.dispose());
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

  it('the audit tells an unreachable provider from a refused login; the caller gets one reason', async () => {
    const c = await open({ jit: false, byVerifiedEmail: false });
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

  for (const [label, global, own] of [
    ['only the global switch', true, false],
    ['only the provider switch', false, true],
  ] as const) {
    it(`never links by a verified email with ${label} on`, async () => {
      const c = await open({ jit: false, byVerifiedEmail: global }, { byVerifiedEmail: own });
      const alice = c.identities.add({ login: 'alice', email: 'alice@example.test' });
      const answer = await c.service.authenticate(await c.credentials('e-1', { email: 'alice@example.test', email_verified: true }), ctx());
      expect(statusOf(answer)).to.eq('failure:not_linked');
      expect(await c.links.list(alice)).to.deep.eq([]);
    });
  }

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
    const login = await c.child.resolve(OidcLogin);
    const begun = await login.begin('corp', {}, { origin: ORIGIN, cookies: {}, navigation: false, ctx: ctx() });
    const query = c.idp.authorize(locationOf(begun)!, { claims: { sub: 'kc-1', groups: ['eng'] } });
    const done = await login.callback('corp', query, { origin: ORIGIN, cookies: { 'spinajs-oidc': begun.cookies[0].Value }, navigation: false, ctx: ctx() });
    expect(done.statusCode).to.eq(303);
    expect(calls).to.have.length(1);
    expect(calls[0][0]).to.deep.eq(alice);
    expect(calls[0][1]).to.deep.include({ provider: 'oidc:corp', subject: 'kc-1' });
    expect((calls[0][1]?.claims as { groups?: string[] }).groups).to.deep.eq(['eng']);
    expect(calls[0][2]).to.eq(0, 'no session exists while the hook runs');
  });

  it('the controller does not boot where the AuthnService cannot be built', async () => {
    const c = await open({ jit: false, byVerifiedEmail: false });
    c.child.register((): AuthnService => {
      throw new Error('no IdentityStore');
    }).as(AuthnService);
    const error = await (async () => c.child.resolve(OidcController))().catch((e: unknown) => e);
    expect(String(error)).to.contain('no IdentityStore');
  });

  /** A link flow of alice for the subject kc-9. */
  async function linkAs(c: Core) {
    const alice = c.identities.add({ login: 'alice' });
    const session = await c.sessions.issue(alice, { method: 'password', strategy: 'local', assurance: 'aal1', mfa: [], authenticatedAt: new Date() });
    const login = await c.child.resolve(OidcLogin);
    const req = (cookies: Record<string, string> = {}) => ({ origin: ORIGIN, cookies, navigation: false, ctx: ctx(), session });
    const begun = await login.beginLink('corp', req());
    expect(begun.statusCode).to.eq(302);
    const query = c.idp.authorize(locationOf(begun)!, { claims: { sub: 'kc-9' } });
    const done = await login.callback('corp', query, req({ 'spinajs-oidc': begun.cookies[0].Value }));
    return { alice, done, login, req };
  }

  it("links and refuses to unlink the last credential through the core's AccountLinkService", async () => {
    const c = await open({ jit: false, byVerifiedEmail: false });
    const { alice, done, login, req } = await linkAs(c);
    expect(done.statusCode).to.eq(303);
    expect((await c.links.find('oidc:corp', 'kc-9'))?.identity).to.deep.eq(alice);
    expect((await login.unlink('corp', {}, req())).statusCode).to.eq(403);
    expect(await c.links.find('oidc:corp', 'kc-9')).to.not.eq(null);
  });

  it('a rule of the app on authn.link refuses the link', async () => {
    const c = await open({ jit: false, byVerifiedEmail: false }, {}, () => [refusingHook('authn.link', 'app_rule')]);
    expect((await linkAs(c)).done.statusCode).to.eq(401);
    expect(await c.links.find('oidc:corp', 'kc-9')).to.eq(null);
  });
});
