import { DefaultAuthnService, MemoryNonceStore } from '@spinajs/authn';
import type { AuthnLoginIdentifiedInput } from '@spinajs/authn';
import { AuthnService, AuthnEventListener, IdentityLinkStore, IdentityStore, MfaStep, NonceStore, PasswordCredentialStore, PrincipalFactory, SessionIssuer } from '@spinajs/authn/contracts';
import type { AuthnContext, Credentials, IdentityRef, SessionHandle } from '@spinajs/authn/contracts';
import { FakeIdentityStore, MemoryLinkStore, MemoryPasswordCredentialStore, MemorySessionIssuer, RecordingEventListener, RecordingPrincipalFactory } from '@spinajs/authn-testing';
import type { FakeMfaStep } from '@spinajs/authn-testing';
import { ActionHook } from '@spinajs/hooks';
import { RecordingActionHook } from '@spinajs/hooks/testing';
import type { Response } from '@spinajs/http';

import { OidcHttpClient } from '../../src/http/client.js';
import { OidcProviders, registerOidcStrategies } from '../../src/providers.js';
import { OidcLogin } from '../../src/login.js';
import { oidcApp, provide } from './oidc-app.js';
import { locationOf } from './responses.js';
import type { OidcRequest } from '../../src/login.js';
import { encodeFlow, flowCookieName } from '../../src/flow/cookie.js';
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FakeIdp } from './fake-idp.js';
import type { FakeLogin } from './fake-idp.js';

export const ORIGIN = 'https://app.example.test';
export const ENV = 'production';
export const SESSION_COOKIE = 'ssid';

export interface WorldOptions {
  readonly provider?: Record<string, unknown>;
  readonly linking?: { jit: boolean; byVerifiedEmail: boolean };
  readonly idp?: FakeIdp;
  readonly name?: string;
  readonly throttle?: Record<string, unknown>;
  /** The action hooks of the app; default the recorder behind `identified()`. */
  readonly hooks?: readonly ActionHook[];
  /** A second factor the app asks after an OIDC login. */
  readonly mfa?: FakeMfaStep;
}

export type World = Awaited<ReturnType<typeof world>>;

/** An app with one provider over a fake IdP: the core's own AuthnService and hooks runner over in-memory stores. */
export async function world(o: WorldOptions = {}) {
  const idp = o.idp ?? (await FakeIdp.withSharedKeys());
  const name = o.name ?? 'corp';
  const service = `oidc:${name}`;
  const nonces = new MemoryNonceStore();
  const linking = o.linking ?? { jit: false, byVerifiedEmail: false };
  const identities = new FakeIdentityStore({ jit: linking.jit });
  const links = new MemoryLinkStore();
  const sessions = new MemorySessionIssuer();
  const passwords = new MemoryPasswordCredentialStore();
  const events = new RecordingEventListener();
  const recorder = new RecordingActionHook(['authn.login.identified']);
  const app = await oidcApp(
    ENV,
    {
      linking,
      strategies: [{ name: service, service }],
      session: { cookie: { name: SESSION_COOKIE, hostPrefix: false } },
      // Named, because @spinajs/authn-orm adds a second throttle to the process as soon as one suite imports it.
      throttle: { service: 'MemoryAuthnThrottle', ...o.throttle },
      ...(o.mfa ? { mfa: { steps: [{ name: o.mfa.name, service: 'TestMfaStep' }], policy: { methods: ['oidc'] } } } : {}),
      oidc: {
        providers: { [name]: { ...(o.provider?.preset ? {} : { issuer: idp.issuer }), clientId: FAKE_CLIENT_ID, clientSecret: { secret: FAKE_CLIENT_SECRET }, ...o.provider } },
        redirects: { success: '/home', failure: '/login' },
      },
    },
    [
      [OidcHttpClient, idp],
      [NonceStore, nonces],
      [IdentityStore, identities],
      [PasswordCredentialStore, passwords],
      [IdentityLinkStore, links],
      [SessionIssuer, sessions],
      [PrincipalFactory, new RecordingPrincipalFactory()],
      [AuthnEventListener, events],
      ...(o.hooks ?? [recorder]).map((h) => [ActionHook, h] as const),
    ],
    (c) => {
      registerOidcStrategies([name], c);
      if (o.mfa) provide(c, MfaStep, o.mfa, 'TestMfaStep');
      // Named here: another suite of the run may have left a factory for it in the root container.
      c.register(DefaultAuthnService).as(AuthnService);
    },
  );
  const strategy = (await app.resolve(OidcProviders)).strategy(name);
  const provider = strategy.provider;
  const options = provider.options;
  const authn = await app.resolve(AuthnService);
  const login = await app.resolve(OidcLogin);
  const ctx = (): AuthnContext => ({ now: new Date(), purpose: 'login', ip: '192.0.2.10' });
  const request = (cookies: Record<string, string> = {}, navigation = false): OidcRequest => ({ origin: ORIGIN, cookies, navigation, ctx: ctx() });
  const flowOf = (a: Response): string => a.cookies.find((c) => c.Name === flowCookieName(ENV))!.Value;

  /** A password login of `id`, `ageSeconds` ago; `pending` waits for its second factor. */
  function passwordSession(id: IdentityRef, s: { ageSeconds?: number; pending?: boolean; assurance?: 'aal1' | 'aal2' } = {}): Promise<SessionHandle> {
    const facts = { method: 'password', strategy: 'local', assurance: s.assurance ?? 'aal1', mfa: s.assurance === 'aal2' ? ['totp'] : [], authenticatedAt: new Date(Date.now() - (s.ageSeconds ?? 0) * 1000) };
    return sessions.issue(id, facts, s.pending ? { pending: { steps: ['totp'] } } : undefined);
  }

  /** begin, play the IdP, callback; returns both answers. */
  async function roundTrip(l: FakeLogin, opts: { withIss?: boolean; returnTo?: string; navigation?: boolean; authorizationEndpoint?: string } = {}) {
    const begun = await login.begin(name, opts.returnTo ? { returnTo: opts.returnTo } : {}, request());
    const query = idp.authorize(locationOf(begun)!, l, { withIss: opts.withIss, authorizationEndpoint: opts.authorizationEndpoint });
    const done = await login.callback(name, query, request({ [flowCookieName(ENV)]: flowOf(begun) }, opts.navigation));
    return { begun, query, done, flow: flowOf(begun) };
  }

  /** What the callback of a login at the IdP hands to the AuthnService. */
  async function credentials(l: FakeLogin): Promise<Credentials> {
    const { flow, location } = await provider.begin({ redirectUri: `${ORIGIN}/auth/oidc/${name}/callback`, mode: 'login', now: new Date() });
    return { kind: 'external', provider: service, payload: { flow: encodeFlow(flow), query: idp.authorize(location, l) } };
  }

  /** The session of a login of `sub`, whose ID token carries `sid` when given. */
  async function signIn(sub: string, sid?: string): Promise<SessionHandle> {
    const r = await authn.authenticate(await credentials({ claims: { sub, ...(sid !== undefined ? { sid } : {}) } }), ctx());
    if (r.status !== 'success' || !r.session) throw new Error(`login of ${sub} failed: ${JSON.stringify(r)}`);
    return r.session;
  }

  /** What the hooks on `authn.login.identified` got, one entry per external login. */
  const identified = () => recorder.calls.filter((c) => c.phase === 'before').map((c) => c.input as AuthnLoginIdentifiedInput);

  return { app, idp, name, options, nonces, provider, identities, links, strategy, sessions, events, service: authn, identified, passwords, login, passwordSession, ctx, request, flowOf, roundTrip, credentials, signIn };
}
