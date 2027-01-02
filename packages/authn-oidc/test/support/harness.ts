import { MemoryAuthnThrottle, MemoryNonceStore } from '@spinajs/authn';
import { AuthenticationStrategy, AuthnEventListener, AuthnService, AuthnThrottle, IdentityLinkStore, IdentityStore, NonceStore, PasswordCredentialStore, PrincipalFactory } from '@spinajs/authn/contracts';
import type { Credentials, ExternalSubject } from '@spinajs/authn/contracts';
import { FakeIdentityStore, FakeStrategy, MemoryLinkStore, MemoryPasswordCredentialStore, RecordingEventListener, RecordingPrincipalFactory, UnsupportedConfig, fakeSeedPort } from '@spinajs/authn-testing';
import type { ConfigOverrides, Harness, HarnessContext, HttpRequest, HttpResponse, IdTokenTamper } from '@spinajs/authn-testing';

import { encodeFlow } from '../../src/flow/cookie.js';
import { OidcHttpClient } from '../../src/http/client.js';
import { OidcProviders } from '../../src/providers.js';
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FakeIdp } from './fake-idp.js';
import type { FakeLogin } from './fake-idp.js';
import { MEMORY_SESSIONS, oidcServer } from './oidc-server.js';
import { PROBE_PATH, ProbeController } from './probe-controller.js';

export const KIT_PROVIDER = 'kit';
export const KIT_STRATEGY = 'oidc:kit';
const SUPPORTED = ['authn.linking.jit', 'authn.linking.byVerifiedEmail'];

function leafKeys(o: unknown, prefix = ''): string[] {
  if (o === null || typeof o !== 'object' || Array.isArray(o)) return [prefix];
  return Object.entries(o).flatMap(([k, v]) => leafKeys(v, prefix ? `${prefix}.${k}` : k));
}

const loginOf = (subject: ExternalSubject, tamper?: IdTokenTamper): FakeLogin => ({
  claims: { sub: subject.subject, ...(subject.email !== undefined ? { email: subject.email, email_verified: subject.emailVerified === true } : {}) },
  ...(tamper ? { tamper } : {}),
});

/**
 * The behaviour harness of the package: a server with the OIDC routes, the login routes of `@spinajs/authn-http` and one
 * provider 'kit' over the fake IdP. Both linking switches of the provider follow the global ones, so a case that turns the
 * global switch on gets the documented both-switches setup.
 */
export async function oidcHarness(ctx: HarnessContext): Promise<Harness> {
  const config: ConfigOverrides = ctx.config ?? {};
  const unsupported = leafKeys(config).filter((k) => k !== '' && !SUPPORTED.includes(k) && !k.startsWith('authn.throttle.'));
  if (unsupported.length > 0) throw new UnsupportedConfig(unsupported);
  const linking = { jit: false, byVerifiedEmail: false, ...config.authn?.linking };

  const idp = await FakeIdp.create();
  const identities = new FakeIdentityStore({ jit: linking.jit });
  const passwords = new MemoryPasswordCredentialStore();
  const links = new MemoryLinkStore();
  const events = new RecordingEventListener();
  const server = await oidcServer({
    config: {
      authn: {
        linking,
        session: MEMORY_SESSIONS,
        strategies: [{ name: 'local', service: 'TestPasswordStrategy' }, { name: KIT_STRATEGY, service: KIT_STRATEGY }],
        throttle: { service: 'TestThrottle', ...config.authn?.throttle },
        oidc: { providers: { [KIT_PROVIDER]: { issuer: idp.issuer, clientId: FAKE_CLIENT_ID, clientSecret: { secret: FAKE_CLIENT_SECRET }, linking } } },
      },
    },
    services: [
      [OidcHttpClient, idp],
      // In memory: @spinajs/authn-orm adds a throttle over the database to the process as soon as one suite imports it.
      [AuthnThrottle, new MemoryAuthnThrottle(), 'TestThrottle'],
      [NonceStore, new MemoryNonceStore()],
      [IdentityStore, identities],
      [PasswordCredentialStore, passwords],
      [IdentityLinkStore, links],
      [PrincipalFactory, new RecordingPrincipalFactory()],
      [AuthnEventListener, events],
      [AuthenticationStrategy, FakeStrategy.password({ identities, passwords }), 'TestPasswordStrategy'],
    ],
    controllers: [ProbeController],
  });

  async function send(req: HttpRequest): Promise<HttpResponse> {
    const json: Record<string, string> = req.body === undefined ? {} : { 'content-type': 'application/json' };
    const res = await server.request(req.path, { method: req.method, headers: { ...json, ...req.headers }, cookies: req.cookies, ...(req.body === undefined ? {} : { body: JSON.stringify(req.body) }) });
    const headers: Record<string, string> = {};
    res.headers.forEach((value, name) => {
      if (name !== 'set-cookie') headers[name] = value;
    });
    const text = await res.text();
    const body: unknown = text === '' ? undefined : /json/i.test(headers['content-type'] ?? '') ? JSON.parse(text) : text;
    return { status: res.status, headers, setCookie: res.headers.getSetCookie(), body };
  }

  const { provider } = (await server.app.resolve(OidcProviders)).strategy(KIT_PROVIDER);
  async function credentialsFor(subject: ExternalSubject): Promise<Credentials> {
    const { flow, location } = await provider.begin({ redirectUri: `${server.base}/auth/oidc/${KIT_PROVIDER}/callback`, mode: 'login', now: new Date() });
    return { kind: 'external', provider: KIT_STRATEGY, payload: { flow: encodeFlow(flow), query: idp.authorize(location, loginOf(subject)) } };
  }

  return {
    service: await server.app.resolve(AuthnService),
    events,
    links,
    seed: fakeSeedPort(identities, passwords),
    external: { provider: KIT_STRATEGY, credentialsFor },
    oidc: {
      provider: KIT_PROVIDER,
      linkProvider: KIT_STRATEGY,
      authorize: async (location, subject, tamper) => idp.authorize(location, loginOf(subject, tamper)),
    },
    http: {
      send,
      origin: server.base,
      sessionCookie: 'ssid',
      socketAddress: '127.0.0.1',
      probePath: `/${PROBE_PATH}`,
      routes: { login: (login, password) => ({ method: 'POST', path: '/auth/login', body: { login, password } }) },
    },
    dispose: () => server.app.dispose(),
  };
}
