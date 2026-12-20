/** Provider tokens under the core's real service, hooks runner and DI. */
import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import type { Class, IContainer } from '@spinajs/di';
import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { AUTHN_CONFIGURATION_SCHEMA, AuthnEventListener, AuthnService, AuthnThrottle, DefaultAuthnService, DEFAULT_THROTTLE_PARAMS, IdentityLinkStore, IdentityStore, MemoryAuthnThrottle, MemoryNonceStore, NonceStore, PrincipalFactory, ProviderTokenStore, SessionIssuer } from '@spinajs/authn';
import type { IdentityRef } from '@spinajs/authn';
import { FakeIdentityStore, MemoryLinkStore, MemoryProviderTokenStore, MemorySessionIssuer, RecordingEventListener, RecordingPrincipalFactory } from '@spinajs/authn-testing';
import { ActionHook, DefaultHooks, Hooks } from '@spinajs/hooks';
import type { ActionPattern, AfterContext } from '@spinajs/hooks';
import { RecordingActionHook } from '@spinajs/hooks/testing';
import { InvalidOption } from '@spinajs/exceptions';

import { AUTHN_OIDC_CONFIGURATION_SCHEMA } from '../src/options/schema.js';
import { OidcHttpClient } from '../src/http/client.js';
import { OidcProviders, registerOidcStrategies } from '../src/providers.js';
import { OidcLogin } from '../src/login.js';
import type { OidcAnswer } from '../src/login.js';
import '../src/tokens/login-hook.js';
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FAKE_ISSUER, FakeIdp } from './support/fake-idp.js';
import type { FakeLogin } from './support/fake-idp.js';
import { B, OID, ORGS, issuerOf, orgIdp } from './support/entra-orgs.js';

const ORIGIN = 'https://app.example.test';
const STRATEGY = 'oidc:corp';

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

async function container(o: { store?: MemoryProviderTokenStore; hooks?: readonly ActionHook[]; idp?: FakeIdp; provider?: Record<string, unknown> }) {
  const idp = o.idp ?? (await FakeIdp.withSharedKeys());
  const identities = new FakeIdentityStore();
  const links = new MemoryLinkStore();
  const sessions = new MemorySessionIssuer();
  const child = DI.RootContainer.child();
  for (const schema of [AUTHN_CONFIGURATION_SCHEMA, AUTHN_OIDC_CONFIGURATION_SCHEMA]) child.register(schema).asValue('__configurationSchema__');
  child.register(
    configurationOf({
      authn: {
        strategies: [{ name: STRATEGY, service: STRATEGY }],
        throttle: { service: 'MemoryAuthnThrottle' },
        linking: { jit: false, byVerifiedEmail: false },
        oidc: { providers: { corp: { ...(o.provider ?? { issuer: FAKE_ISSUER }), clientId: FAKE_CLIENT_ID, clientSecret: { secret: FAKE_CLIENT_SECRET }, access: { scopes: ['Files.ReadWrite'] } } } },
      },
    }),
  ).as(Configuration);
  await child.resolve(Configuration);
  bind(child, AuthnThrottle, 'MemoryAuthnThrottle', new MemoryAuthnThrottle(DEFAULT_THROTTLE_PARAMS));
  bind(child, IdentityStore, 'KitIdentityStore', identities);
  bind(child, IdentityLinkStore, 'KitIdentityLinkStore', links);
  bind(child, SessionIssuer, 'KitSessionIssuer', sessions);
  bind(child, PrincipalFactory, 'KitPrincipalFactory', new RecordingPrincipalFactory());
  bind(child, AuthnEventListener, 'KitEvents', new RecordingEventListener());
  bind(child, OidcHttpClient, 'KitIdp', idp);
  bind(child, NonceStore, 'KitNonces', new MemoryNonceStore());
  if (o.store) bind(child, ProviderTokenStore, 'KitProviderTokens', o.store);
  registerOidcStrategies(['corp'], child);
  child.register(DefaultHooks).as(Hooks);
  (o.hooks ?? []).forEach((h, i) => bind(child, ActionHook, `TestActionHook${i}`, h));
  child.register(DefaultAuthnService).as(AuthnService);
  return { child, idp, identities, links, sessions };
}

describe('authn-oidc: provider tokens under the core service', function () {
  this.timeout(30000);
  const opened: IContainer[] = [];

  after(async () => {
    for (const c of opened) await c.dispose();
  });

  it('refuses to boot a provider with access when no ProviderTokenStore is registered', async () => {
    const c = await container({});
    opened.push(c.child);
    // Importing @spinajs/authn-orm (another suite does) registers DbProviderTokenStore in the root container, and a child
    // container cannot hide a parent's registration.
    const rootStores = DI.RootContainer.getRegisteredTypes(ProviderTokenStore, false) ?? [];
    rootStores.forEach((t) => DI.unregister(ProviderTokenStore, t));
    let error: unknown;
    try {
      await c.child.resolve(OidcProviders);
    } catch (e) {
      error = e;
    } finally {
      rootStores.forEach((t) => DI.register(t).as(ProviderTokenStore));
    }
    expect(error).to.be.instanceOf(InvalidOption);
    if (!(error instanceof InvalidOption)) return;
    expect(error.message).to.contain('authn.oidc.providers.corp.access');
  });

  /** An OIDC login of `sub` through OidcLogin.callback, as the callback route runs it, with the keeper OidcProviders built. */
  async function callback(c: Awaited<ReturnType<typeof container>>, sub: string, claims: FakeLogin['claims'] = {}): Promise<OidcAnswer> {
    const providers = await c.child.resolve(OidcProviders);
    expect(providers.tokenKeeper).to.not.eq(null);
    const login = new OidcLogin({
      strategies: providers.strategies(),
      service: await c.child.resolve(AuthnService),
      sessions: c.sessions,
      redirects: { success: '/ok', failure: '/failed' },
      env: 'test',
      sessionCookie: (h) => ({ Name: 'ssid', Value: h.id, Options: {} }),
      callbackPath: (p) => `/auth/oidc/${p}/callback`,
      tokens: providers.tokenKeeper,
    });
    const ctx = () => ({ now: new Date(), purpose: 'login' as const, ip: '192.0.2.10' });
    const begun = await login.begin('corp', { origin: ORIGIN, cookies: {}, query: {}, navigation: false, ctx: ctx() });
    const query = c.idp.authorize(begun.location!, { claims: { sub, ...claims } });
    return login.callback('corp', { origin: ORIGIN, cookies: { 'spinajs-oidc': begun.cookies[0].Value }, query, navigation: false, ctx: ctx() });
  }

  async function aliceIn(c: Awaited<ReturnType<typeof container>>): Promise<IdentityRef> {
    opened.push(c.child);
    const alice = c.identities.add({ login: 'alice' });
    await c.links.link(alice, { provider: STRATEGY, subject: 'kc-1' });
    c.idp.grantScope = 'openid Files.ReadWrite offline_access';
    return alice;
  }

  it('keeps the set when an authn.login hook makes the strategy fill a copy of the credentials', async () => {
    const store = new MemoryProviderTokenStore();
    const loginHook = new RecordingActionHook(['authn.login']);
    const c = await container({ store, hooks: [loginHook] });
    const alice = await aliceIn(c);
    expect((await callback(c, 'kc-1')).status).to.eq(303);
    expect(loginHook.calls.map((call) => call.phase)).to.deep.eq(['before', 'after']);
    const rec = await store.get(alice, 'corp');
    expect(rec?.subject).to.eq('kc-1');
    expect(rec?.refreshToken).to.be.a('string');
  });

  it('the registered ProviderTokenLoginHook of a child container stores the set before the app after hooks run', async () => {
    const store = new MemoryProviderTokenStore();
    const seen: (string | null)[] = [];
    class GroupsHook extends ActionHook<'authn.login.identified'> {
      public readonly actions: readonly ActionPattern[] = ['authn.login.identified'];
      public async after(ctx: AfterContext<'authn.login.identified'>): Promise<void> {
        seen.push((await store.get(ctx.input.identity, 'corp'))?.accessToken ?? null);
      }
    }
    const c = await container({ store, hooks: [new GroupsHook()] });
    await aliceIn(c);
    expect((await callback(c, 'kc-1')).status).to.eq(303);
    expect(seen).to.have.length(1);
    expect(seen[0]).to.be.a('string');
  });

  it('with an authn.login hook too, the set is stored before the app after hooks run', async () => {
    const store = new MemoryProviderTokenStore();
    const seen: (string | null)[] = [];
    class GroupsHook extends ActionHook<'authn.login.identified'> {
      public readonly actions: readonly ActionPattern[] = ['authn.login.identified'];
      public async after(ctx: AfterContext<'authn.login.identified'>): Promise<void> {
        seen.push((await store.get(ctx.input.identity, 'corp'))?.accessToken ?? null);
      }
    }
    const c = await container({ store, hooks: [new RecordingActionHook(['authn.login']), new GroupsHook()] });
    await aliceIn(c);
    expect((await callback(c, 'kc-1')).status).to.eq(303);
    expect(seen).to.have.length(1);
    expect(seen[0]).to.be.a('string');
  });

  it('a login the tenant check refuses leaves no set on the copy the authn.login after hooks get, and stores nothing', async () => {
    const store = new MemoryProviderTokenStore();
    const captures: unknown[] = [];
    class LoginHook extends ActionHook<'authn.login'> {
      public readonly actions: readonly ActionPattern[] = ['authn.login'];
      public async after(ctx: AfterContext<'authn.login'>): Promise<void> {
        captures.push(captureOf(ctx.input.credentials));
      }
    }
    const c = await container({ store, hooks: [new LoginHook()], idp: await orgIdp(), provider: ORGS });
    opened.push(c.child);
    c.idp.grantScope = 'openid profile Files.ReadWrite';
    expect((await callback(c, 'pairwise-1', { oid: OID, tid: B, iss: issuerOf(B) })).status).to.eq(401);
    expect(captures).to.have.length(1);
    const [capture] = captures;
    expect(capture).to.be.an('object');
    if (typeof capture !== 'object' || capture === null) return;
    expect('tokens' in capture).to.eq(false);
    expect(store.rows.size).to.eq(0);
  });
});

function captureOf(credentials: unknown): unknown {
  if (typeof credentials !== 'object' || credentials === null || !('payload' in credentials)) return undefined;
  const { payload } = credentials;
  return typeof payload === 'object' && payload !== null && 'capture' in payload ? payload.capture : undefined;
}
