import { MemoryNonceStore } from '@spinajs/authn';
import { AuthnService, IdentityLinkStore, IdentityStore, NonceStore, PasswordCredentialStore, SessionIssuer } from '@spinajs/authn/contracts';
import type { AuthnContext, ExternalSubject, IdentityRef } from '@spinajs/authn/contracts';
import type { AuthnLoginIdentifiedInput } from '@spinajs/authn';
import { ActionHook } from '@spinajs/hooks';
import type { ActionPattern, BeforeContext } from '@spinajs/hooks';
import { EnrolledMfaPolicy, FakeAuthnService, FakeBackoffThrottle, FakeIdentityStore, MemoryLinkStore, MemoryPasswordCredentialStore, MemorySessionIssuer, RecordingEventListener, RecordingPrincipalFactory, throttleParams } from '@spinajs/authn-testing';
import type { Response } from '@spinajs/http';

import { OidcHttpClient } from '../../src/http/client.js';
import { OidcProviders } from '../../src/providers.js';
import { OidcLogin } from '../../src/login.js';
import { oidcApp, provide } from './oidc-app.js';
import { recordingLog } from './recording-log.js';
import { hooksOf } from './hooks.js';
import { locationOf } from './responses.js';
import type { OidcRequest } from '../../src/login.js';
import { flowCookieName } from '../../src/flow/cookie.js';
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FakeIdp } from './fake-idp.js';
import type { FakeLogin } from './fake-idp.js';

export const ORIGIN = 'https://app.example.test';
export const ENV = 'production';
export const SESSION_COOKIE = 'ssid';

/** An app's hook on `authn.login.identified`: records the identity and the mapped subject of every external login. */
export class RecordingHook extends ActionHook<'authn.login.identified'> {
  public readonly actions: readonly ActionPattern[] = ['authn.login.identified'];
  public readonly calls: [IdentityRef, ExternalSubject][] = [];
  public fail = false;
  async before(ctx: BeforeContext<'authn.login.identified'>): Promise<void> {
    const input: AuthnLoginIdentifiedInput = ctx.input;
    if (input.external) this.calls.push([input.identity, input.external]);
    if (this.fail) throw new Error('hook failed');
  }
}

export interface WorldOptions {
  readonly provider?: Record<string, unknown>;
  readonly linking?: { jit: boolean; byVerifiedEmail: boolean };
  readonly idp?: FakeIdp;
  readonly name?: string;
  readonly throttle?: Record<string, unknown>;
  /** false: the app registers no IdentityStore. */
  readonly identityStore?: false;
}

/** One provider over a fake IdP, with the kit's fake AuthnService (which runs the recording hook through the hooks runner) and in-memory stores. */
export async function world(o: WorldOptions = {}) {
  const idp = o.idp ?? (await FakeIdp.withSharedKeys());
  const name = o.name ?? 'corp';
  const nonces = new MemoryNonceStore();
  const linking = o.linking ?? { jit: false, byVerifiedEmail: false };
  const identities = new FakeIdentityStore({ jit: linking.jit });
  const links = new MemoryLinkStore();
  const sessions = new MemorySessionIssuer();
  const passwords = new MemoryPasswordCredentialStore();
  const app = await oidcApp(
    ENV,
    {
      linking,
      session: { cookie: { name: SESSION_COOKIE, hostPrefix: false } },
      oidc: {
        providers: { [name]: { ...(o.provider?.preset ? {} : { issuer: idp.issuer }), clientId: FAKE_CLIENT_ID, clientSecret: { secret: FAKE_CLIENT_SECRET }, ...o.provider } },
        redirects: { success: '/home', failure: '/login' },
      },
    },
    [
      [OidcHttpClient, idp],
      [NonceStore, nonces],
      [IdentityStore, o.identityStore === false ? undefined : identities],
      [PasswordCredentialStore, passwords],
      [IdentityLinkStore, links],
      [SessionIssuer, sessions],
    ],
  );
  const strategy = (await app.resolve(OidcProviders)).strategy(name);
  const provider = strategy.provider;
  const options = provider.options;
  const events = new RecordingEventListener();
  const hook = new RecordingHook();
  const service = new FakeAuthnService({
    strategies: [strategy],
    throttle: new FakeBackoffThrottle(throttleParams(o.throttle ? ({ authn: { throttle: o.throttle } } as never) : {})),
    identities,
    links,
    linking,
    policy: new EnrolledMfaPolicy([]),
    steps: [],
    sessions,
    listeners: [events],
    principals: new RecordingPrincipalFactory(),
    hooks: await hooksOf(hook),
  });
  provide(app.container, AuthnService, service);
  const login = await app.resolve(OidcLogin);
  const logged: string[] = [];
  Object.defineProperty(login, 'Log', { value: recordingLog(logged) });
  const ctx = (): AuthnContext => ({ now: new Date(), purpose: 'login', ip: '192.0.2.10' });
  const request = (query: OidcRequest['query'] = {}, cookies: Record<string, string> = {}, navigation = false): OidcRequest => ({ origin: ORIGIN, cookies, query, navigation, ctx: ctx() });
  const flowOf = (a: Response): string => a.cookies.find((c) => c.Name === flowCookieName(ENV))!.Value;

  /** begin, play the IdP, callback; returns both answers. */
  async function roundTrip(l: FakeLogin, opts: { withIss?: boolean; returnTo?: string; navigation?: boolean; authorizationEndpoint?: string } = {}) {
    const begun = await login.begin(name, request(opts.returnTo ? { returnTo: opts.returnTo } : {}));
    const query = idp.authorize(locationOf(begun)!, l, { withIss: opts.withIss, authorizationEndpoint: opts.authorizationEndpoint });
    const done = await login.callback(name, request(query, { [flowCookieName(ENV)]: flowOf(begun) }, opts.navigation));
    return { begun, query, done, flow: flowOf(begun) };
  }

  return { idp, name, options, nonces, provider, identities, links, strategy, sessions, events, service, hook, passwords, login, logged, ctx, request, flowOf, roundTrip };
}
