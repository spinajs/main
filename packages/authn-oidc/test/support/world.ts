import { AuthnAudit, MemoryNonceStore } from '@spinajs/authn';
import { MfaPolicy } from '@spinajs/authn/contracts';
import type { AuthnContext, ExternalSubject, IdentityLinkStore, IdentityRef, IdentityStore, MfaStep, ProviderTokenStore, SessionHandle, SessionIssuer } from '@spinajs/authn/contracts';
import type { AuthnLoginIdentifiedInput } from '@spinajs/authn';
import { ActionHook } from '@spinajs/hooks';
import type { ActionPattern, BeforeContext } from '@spinajs/hooks';
import { EnrolledMfaPolicy, FakeAuthnService, FakeBackoffThrottle, FakeIdentityStore, MemoryLinkStore, MemorySessionIssuer, RecordingEventListener, RecordingPrincipalFactory, throttleParams } from '@spinajs/authn-testing';

import { readOidcOptions } from './oidc-config.js';
import type { OidcHttpClient } from '../../src/http/client.js';
import { OidcProvider } from '../../src/provider.js';
import { OidcStrategy } from '../../src/strategy.js';
import { OidcLogin } from '../../src/login.js';
import { recordingLog } from './recording-log.js';
import { hooksWithin } from './hooks.js';
import type { OidcAnswer, OidcRequest } from '../../src/login.js';
import { flowCookieName } from '../../src/flow/cookie.js';
import { OidcAccountLinks } from '../../src/links.js';
import type { OidcLinkResult } from '../../src/links.js';
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FakeIdp } from './fake-idp.js';
import type { FakeLogin } from './fake-idp.js';
import { OidcIssuerTenants, configuredTenantsOf } from '../../src/tenants.js';
import type { OidcProviderSource } from '../../src/contracts.js';
import { ProviderTokenKeeper } from '../../src/tokens/keeper.js';
import { ProviderTokenLoginHook } from '../../src/tokens/login-hook.js';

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

/** N1's AccountLinkService rules, enough for the link routes: own active fresh session, unique subjects, never the last credential. */
export class FakeAccountLinks extends OidcAccountLinks {
  public readonly withPassword = new Set<string>();
  public readonly calls: string[] = [];

  constructor(
    protected readonly sessions: SessionIssuer,
    protected readonly links: IdentityLinkStore,
    protected readonly maxAgeSeconds = 300,
  ) {
    super();
  }

  protected async holder(session: SessionHandle, ctx: AuthnContext): Promise<IdentityRef | null> {
    const r = await this.sessions.restore(session.id);
    if (!r || r.handle.state !== 'active' || ctx.purpose !== 'link' || ctx.session?.id !== session.id) return null;
    return ctx.now.getTime() - r.facts.authenticatedAt.getTime() <= this.maxAgeSeconds * 1000 ? r.identity : null;
  }

  async link(session: SessionHandle, external: ExternalSubject, ctx: AuthnContext): Promise<OidcLinkResult> {
    this.calls.push(`link ${external.provider} ${external.subject}`);
    const id = await this.holder(session, ctx);
    if (!id || (await this.links.find(external.provider, external.subject))) return { ok: false };
    return { ok: true, link: await this.links.link(id, external) };
  }

  async unlink(session: SessionHandle, linkId: string, ctx: AuthnContext): Promise<{ ok: boolean }> {
    this.calls.push(`unlink ${linkId}`);
    const id = await this.holder(session, ctx);
    if (!id) return { ok: false };
    const mine = await this.links.list(id);
    if (!mine.some((l) => l.id === linkId)) return { ok: false };
    if (mine.length === 1 && !this.withPassword.has(id.id)) return { ok: false };
    await this.links.unlink(linkId);
    return { ok: true };
  }
}

/** OidcIssuerTenants over the world's own provider source, as ConfigOidcIssuerTenants reads authn.oidc. */
export class ConfiguredTenants extends OidcIssuerTenants {
  public readonly asked: [string, string][] = [];
  constructor(private readonly sources: ReadonlyMap<string, OidcProviderSource>) {
    super();
  }
  async allows(provider: string, tid: string): Promise<boolean> {
    this.asked.push([provider, tid]);
    const source = this.sources.get(provider);
    return source !== undefined && (configuredTenantsOf(source)?.includes(tid) ?? false);
  }
}

/** Every login of every identity must pass `steps`. */
class RequiredMfa extends MfaPolicy {
  constructor(private readonly names: readonly string[]) {
    super();
  }
  async steps(): Promise<ReadonlyMap<string, MfaStep>> {
    return new Map();
  }
  async required(): Promise<readonly string[]> {
    return this.names;
  }
}

export interface WorldOptions {
  readonly provider?: Record<string, unknown>;
  readonly linking?: { jit: boolean; byVerifiedEmail: boolean };
  readonly idp?: FakeIdp;
  /** What the provider sends its requests through; default: the fake IdP itself. */
  readonly http?: OidcHttpClient;
  readonly name?: string;
  readonly throttle?: Record<string, unknown>;
  readonly tenants?: OidcIssuerTenants | null;
  /** Set: the login keeps provider tokens there, through ProviderTokenKeeper and ProviderTokenLoginHook. */
  readonly tokens?: ProviderTokenStore;
  /** More hooks for the runner, after the world's own. */
  readonly hooks?: readonly ActionHook[];
  /** What the keeper asks about an identity; default: every identity exists. */
  readonly identities?: Pick<IdentityStore, 'status'>;
  /** Steps every login must pass, so it answers mfa_required. */
  readonly mfa?: readonly string[];
  /** The runner's bound per hook call; default 5000. */
  readonly hookTimeoutMs?: number;
}

/** One provider over a fake IdP, with the kit's fake AuthnService (which runs the recording hook through the hooks runner), stores. */
export async function world(o: WorldOptions = {}) {
  const idp = o.idp ?? (await FakeIdp.withSharedKeys());
  const name = o.name ?? 'corp';
  const options = readOidcOptions({ providers: { [name]: { ...(o.provider?.preset ? {} : { issuer: idp.issuer }), clientId: FAKE_CLIENT_ID, clientSecret: { secret: FAKE_CLIENT_SECRET }, ...o.provider } } }, ENV).providers.get(name)!;
  const nonces = new MemoryNonceStore();
  const provider = new OidcProvider(options, o.http ?? idp, nonces, false);
  const linking = o.linking ?? { jit: false, byVerifiedEmail: false };
  const identities = new FakeIdentityStore({ jit: linking.jit });
  const links = new MemoryLinkStore();
  const tenants = o.tenants === undefined ? new ConfiguredTenants(new Map([[name, options.source]])) : o.tenants;
  const events = new RecordingEventListener();
  const logged: string[] = [];
  const audit = AuthnAudit.over([events]);
  const known = o.identities ?? { status: async () => ({ exists: true, active: true, banned: false, deleted: false }) };
  const keeper = o.tokens ? new ProviderTokenKeeper({ store: o.tokens, audit, identities: known, log: recordingLog(logged) }) : null;
  const strategy = new OidcStrategy({ provider, links, identities, linking, tenants, tokens: keeper });
  const sessions = new MemorySessionIssuer();
  const hook = new RecordingHook();
  const keepHook = keeper ? [new ProviderTokenLoginHook(keeper, new Map([[name, provider]]))] : [];
  const service = new FakeAuthnService({
    strategies: [strategy],
    throttle: new FakeBackoffThrottle(throttleParams(o.throttle ? ({ authn: { throttle: o.throttle } } as never) : {})),
    identities,
    links,
    linking,
    policy: o.mfa ? new RequiredMfa(o.mfa) : new EnrolledMfaPolicy([]),
    steps: [],
    sessions,
    listeners: [events],
    principals: new RecordingPrincipalFactory(),
    hooks: await hooksWithin(o.hookTimeoutMs ?? 5000, ...keepHook, hook, ...(o.hooks ?? [])),
  });
  const linker = new FakeAccountLinks(sessions, links);
  const login = new OidcLogin({
    tokens: keeper,
    linker,
    links,
    strategies: new Map([[name, strategy]]),
    service,
    sessions,
    redirects: { success: '/home', failure: '/login' },
    env: ENV,
    sessionCookie: (h: SessionHandle) => ({ Name: SESSION_COOKIE, Value: h.id, Options: { httpOnly: true } }),
    callbackPath: (p) => `/auth/oidc/${p}/callback`,
    log: recordingLog(logged),
  });
  const ctx = (): AuthnContext => ({ now: new Date(), purpose: 'login', ip: '192.0.2.10' });
  const request = (query: Record<string, unknown> = {}, cookies: Record<string, string> = {}, navigation = false): OidcRequest => ({ origin: ORIGIN, cookies, query, navigation, ctx: ctx() });
  const flowOf = (a: OidcAnswer): string => a.cookies.find((c) => c.Name === flowCookieName(ENV))!.Value;

  /** begin, play the IdP, callback; returns both answers. */
  async function roundTrip(l: FakeLogin, opts: { withIss?: boolean; returnTo?: string; navigation?: boolean; authorizationEndpoint?: string } = {}) {
    const begun = await login.begin(name, request(opts.returnTo ? { returnTo: opts.returnTo } : {}));
    const query = idp.authorize(begun.location!, l, { withIss: opts.withIss, authorizationEndpoint: opts.authorizationEndpoint });
    const done = await login.callback(name, request(query, { [flowCookieName(ENV)]: flowOf(begun) }, opts.navigation));
    return { begun, query, done, flow: flowOf(begun) };
  }

  return { idp, name, options, nonces, provider, identities, links, strategy, tenants, sessions, events, service, hook, linker, login, logged, ctx, request, flowOf, roundTrip, keeper };
}
