import { Autoinject, Container, LazyInject } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import '@spinajs/authn-http/register-schema';
import { AuthnService, IdentityLinkStore, NonceStore, SessionIssuer } from '@spinajs/authn/contracts';
import type { AuthnContext, SessionHandle } from '@spinajs/authn/contracts';
import { AuthnSession, SessionCookies, publicOriginOf } from '@spinajs/authn-http';
import { BaseController, BasePath, Body, CsrfExempt, Del, Get, Header, OnError, Param, Post, RateLimit, configuredRateLimit, isTrustedPeer } from '@spinajs/http';
import type { ErrorContext, IMiddlewareContext } from '@spinajs/http';
import { InvalidArgument } from '@spinajs/exceptions';
import { Log, Logger } from '@spinajs/log';
import { Hooks } from '@spinajs/hooks';
import { ValidationFailed } from '@spinajs/validation';

import { OidcLogin, isNavigation, oidcFailure } from '../login.js';
import { AUTHN_OIDC_RATE_LIMITS } from '../options/schema.js';
import { OidcResponse } from '../oidc-response.js';
import { OIDC_LOGOUT_INVALID, OidcBackchannelLogout } from '../token/logout-token.js';
import type { OidcRequest } from '../login.js';
import { OidcAccountLinks } from '../links.js';
import { OidcProviders } from '../providers.js';
import { OIDC_ORIGIN_HEADER_MAX, checkedRequestOrigin } from '../origin.js';
import { isDevOrTestEnv } from '@spinajs/configuration-common';
import { flowCookieName } from '../flow/cookie.js';
import { OidcBeginQuery, OidcCallbackQueryDto, OidcUnlinkQuery, oidcHeader, oidcProviderParam } from '../dto.js';
import type { BackchannelForm } from '../dto.js';
import { Connection, QueryObject } from '../args.js';
import type { OidcConnection } from '../args.js';
// Registers the RP-initiated logout extension and the oidc:<name> strategies: the controller scan imports this file, and an app may never import the package entry.
import '../logout-extension.js';
import '../bootstrap.js';

export { OidcResponse };

const ROUTE_PREFIX = 'auth/oidc';
const FORM = 'application/x-www-form-urlencoded';

/** The first value of `name` in a Cookie header, as cookie-parser takes it. */
function cookieOf(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

const isForm = (contentType: string | undefined): boolean => (contentType ?? '').split(';')[0].trim().toLowerCase() === FORM;

/** What the routes read from decorated arguments. */
interface RequestFacts {
  readonly query?: object;
  readonly cookie?: string;
  readonly userAgent?: string;
  readonly host?: string;
  readonly forwardedProto?: string;
  readonly forwardedHost?: string;
  readonly fetchMode?: string;
  readonly fetchSite?: string;
  readonly accept?: string;
  readonly connection: OidcConnection;
  readonly session: SessionHandle | null;
}

const PROVIDER = oidcProviderParam;
const HEADER = oidcHeader();
const HOST = oidcHeader(OIDC_ORIGIN_HEADER_MAX);

/**
 * Input that fails validation answers as the login's failure does (303 to the failure page for a navigation, 401
 * otherwise, flow cookie cleared), not with the validator's 400.
 */
const refuseInput = (_err: Error, ctx: ErrorContext) => (ctx.controller as OidcController).refuse(ctx.req);

const routeLimit = configuredRateLimit('authn.oidc.rateLimit', AUTHN_OIDC_RATE_LIMITS, { headers: false });

/** The shipped `@RateLimit` of a route: over the limit it answers as the login's failure does, with `Retry-After`. */
const OidcRateLimit = (name: keyof typeof AUTHN_OIDC_RATE_LIMITS) =>
  routeLimit(name, { answer: (retryAfterSeconds: number, ctx: IMiddlewareContext) => (ctx.controller as OidcController).refuse(ctx.req, retryAfterSeconds) });

/**
 * `GET /auth/oidc/:provider`, `GET /auth/oidc/:provider/callback`, the link routes `POST` / `DELETE
 * /auth/oidc/:provider/link` (design §22.15), and `POST /auth/oidc/:provider/backchannel-logout`, which the IdP calls
 * server to server, so it is `@CsrfExempt()`. The logic lives in OidcLogin; this maps express to it. The restored
 * session comes from authn-http's middleware (`req.storage.AuthnSession`).
 */
@BasePath(ROUTE_PREFIX)
@OnError([ValidationFailed, InvalidArgument], refuseInput, { stages: ['arguments'] })
export class OidcController extends BaseController {
  @Logger('authn-oidc')
  protected Log: Log;

  protected flow: Promise<OidcLogin> | undefined;
  protected logout: OidcBackchannelLogout | undefined;
  protected warnedHttpOrigin = false;
  protected warnedFlowCookieHost = false;

  @Autoinject(Container)
  protected Container!: IContainer;

  @Config('authn.http.publicOrigin')
  protected PublicOrigin: string | null | undefined;

  @LazyInject(SessionCookies)
  protected Cookies: Promise<SessionCookies>;

  @Autoinject(OidcProviders)
  protected Providers: OidcProviders;

  @Autoinject(SessionIssuer)
  protected Sessions: SessionIssuer;

  @Autoinject(OidcAccountLinks, { optional: true })
  protected Linker: OidcAccountLinks | undefined;

  @Autoinject(IdentityLinkStore, { optional: true })
  protected Links: IdentityLinkStore | undefined;

  @Autoinject(NonceStore)
  protected Nonces: NonceStore;

  @Autoinject(Hooks)
  protected Hooks: Hooks;

  @Get(':provider')
  @OidcRateLimit('begin')
  public async begin(
    @Param(PROVIDER) provider: string,
    @QueryObject() query: OidcBeginQuery,
    @AuthnSession() session: SessionHandle | null,
    @Connection() connection: OidcConnection,
    @Header('user-agent', HEADER) userAgent?: string,
    @Header('host', HOST) host?: string,
    @Header('x-forwarded-proto', HOST) forwardedProto?: string,
    @Header('x-forwarded-host', HOST) forwardedHost?: string,
    @Header('sec-fetch-mode', HEADER) fetchMode?: string,
    @Header('sec-fetch-site', HEADER) fetchSite?: string,
    @Header('accept', HEADER) accept?: string,
  ) {
    const login = await this.login();
    const facts = { session, connection, userAgent, host, forwardedProto, forwardedHost, fetchMode, fetchSite, accept, query };
    this.warnFlowCookieHost(provider, facts);
    return new OidcResponse(await login.begin(provider, this.requestOf(facts)));
  }

  @Get(':provider/callback')
  @OidcRateLimit('callback')
  public async callback(
    @Param(PROVIDER) provider: string,
    @QueryObject() query: OidcCallbackQueryDto,
    @AuthnSession() session: SessionHandle | null,
    @Connection() connection: OidcConnection,
    @Header('cookie', HEADER) cookie?: string,
    @Header('user-agent', HEADER) userAgent?: string,
    @Header('host', HOST) host?: string,
    @Header('x-forwarded-proto', HOST) forwardedProto?: string,
    @Header('x-forwarded-host', HOST) forwardedHost?: string,
    @Header('sec-fetch-mode', HEADER) fetchMode?: string,
    @Header('sec-fetch-site', HEADER) fetchSite?: string,
    @Header('accept', HEADER) accept?: string,
  ) {
    const login = await this.login();
    return new OidcResponse(await login.callback(provider, this.requestOf({ session, connection, userAgent, host, forwardedProto, forwardedHost, fetchMode, fetchSite, accept, query, cookie })));
  }

  @Post(':provider/link')
  @OidcRateLimit('link')
  public async beginLink(
    @Param(PROVIDER) provider: string,
    @AuthnSession() session: SessionHandle | null,
    @Connection() connection: OidcConnection,
    @Header('user-agent', HEADER) userAgent?: string,
    @Header('host', HOST) host?: string,
    @Header('x-forwarded-proto', HOST) forwardedProto?: string,
    @Header('x-forwarded-host', HOST) forwardedHost?: string,
    @Header('sec-fetch-mode', HEADER) fetchMode?: string,
    @Header('sec-fetch-site', HEADER) fetchSite?: string,
    @Header('accept', HEADER) accept?: string,
  ) {
    const login = await this.login();
    const facts = { session, connection, userAgent, host, forwardedProto, forwardedHost, fetchMode, fetchSite, accept };
    this.warnFlowCookieHost(provider, facts);
    return new OidcResponse(await login.beginLink(provider, this.requestOf(facts)));
  }

  @Del(':provider/link')
  @OidcRateLimit('link')
  public async unlink(
    @Param(PROVIDER) provider: string,
    @QueryObject() query: OidcUnlinkQuery,
    @AuthnSession() session: SessionHandle | null,
    @Connection() connection: OidcConnection,
    @Header('user-agent', HEADER) userAgent?: string,
    @Header('host', HOST) host?: string,
    @Header('x-forwarded-proto', HOST) forwardedProto?: string,
    @Header('x-forwarded-host', HOST) forwardedHost?: string,
    @Header('sec-fetch-mode', HEADER) fetchMode?: string,
    @Header('sec-fetch-site', HEADER) fetchSite?: string,
    @Header('accept', HEADER) accept?: string,
  ) {
    const login = await this.login();
    return new OidcResponse(await login.unlink(provider, this.requestOf({ session, connection, userAgent, host, forwardedProto, forwardedHost, fetchMode, fetchSite, accept, query })));
  }

  @CsrfExempt()
  // A refused logout token leaves alive a session that should end, and IdPs rarely retry: never limited, not even by a global floor.
  @RateLimit({ config: false })
  @OnError([ValidationFailed, InvalidArgument], () => new OidcResponse(OIDC_LOGOUT_INVALID), { stages: ['arguments'] })
  @Post(':provider/backchannel-logout')
  public async backchannelLogout(
    @Param(PROVIDER) provider: string,
    @Connection() connection: OidcConnection,
    @Header('content-type', oidcHeader(256)) contentType?: string,
    @Body() logoutForm?: BackchannelForm,
    @Header('user-agent', HEADER) userAgent?: string,
  ): Promise<OidcResponse> {
    this.logout ??= new OidcBackchannelLogout({
      strategies: this.Providers.strategies(),
      sessions: this.Sessions,
      links: this.Links ?? null,
      nonces: this.Nonces,
      log: { warn: (...args: unknown[]) => this.Log?.warn(...(args as Parameters<Log['warn']>)) },
      hooks: this.Hooks,
    });
    // Section 2.5: the token comes form-encoded only.
    const form = isForm(contentType) ? logoutForm : undefined;
    const now = new Date();
    return new OidcResponse(await this.logout.receive(provider, form, now, { ...this.contextOf({ connection, userAgent }, now), purpose: 'request' }));
  }

  /** Re-authenticates the current session at the provider; the callback refreshes its authenticatedAt (FreshAuth). */
  @Get(':provider/reauth')
  @OidcRateLimit('reauth')
  public async reauth(
    @Param(PROVIDER) provider: string,
    @QueryObject() query: OidcBeginQuery,
    @AuthnSession() session: SessionHandle | null,
    @Connection() connection: OidcConnection,
    @Header('user-agent', HEADER) userAgent?: string,
    @Header('host', HOST) host?: string,
    @Header('x-forwarded-proto', HOST) forwardedProto?: string,
    @Header('x-forwarded-host', HOST) forwardedHost?: string,
    @Header('sec-fetch-mode', HEADER) fetchMode?: string,
    @Header('sec-fetch-site', HEADER) fetchSite?: string,
    @Header('accept', HEADER) accept?: string,
  ) {
    const login = await this.login();
    const facts = { session, connection, userAgent, host, forwardedProto, forwardedHost, fetchMode, fetchSite, accept, query };
    this.warnFlowCookieHost(provider, facts);
    return new OidcResponse(await login.beginReauth(provider, this.requestOf(facts)));
  }

  /** The answer to a request refused before its action; public for the decorators of the routes. */
  public refuse(req: { get(name: string): string | undefined }, retryAfterSeconds?: number): OidcResponse {
    return new OidcResponse(oidcFailure(isNavigation(req.get('sec-fetch-mode'), req.get('accept')), this.Providers.options.redirects.failure, this.env, retryAfterSeconds));
  }

  protected contextOf(f: Pick<RequestFacts, 'connection' | 'userAgent'>, now: Date): AuthnContext {
    return { now, purpose: 'login', ...(f.connection.clientIp ? { ip: f.connection.clientIp } : {}), ...(f.userAgent ? { userAgent: f.userAgent } : {}) };
  }

  protected requestOf(f: RequestFacts): OidcRequest {
    const ctx = this.contextOf(f, new Date());
    const flowName = flowCookieName(this.env);
    const flow = cookieOf(f.cookie, flowName);
    return {
      origin: this.originOf(f),
      cookies: flow === undefined ? {} : { [flowName]: flow },
      query: { ...f.query },
      navigation: isNavigation(f.fetchMode, f.accept),
      ctx,
      session: f.session,
      ...(f.fetchSite ? { fetchSite: f.fetchSite } : {}),
    };
  }

  /** `authn.http.publicOrigin` when set; else the request's origin, undefined when it is no valid origin. */
  protected originOf(f: RequestFacts): string | undefined {
    const configured = publicOriginOf(this.PublicOrigin);
    const origin = configured ?? this.checkedOriginOf(f);
    if (origin === undefined) return undefined;
    if (!this.warnedHttpOrigin && origin.startsWith('http:') && !isDevOrTestEnv(this.env)) {
      this.warnedHttpOrigin = true;
      this.Log?.warn(
        configured === undefined
          ? 'authn-oidc: the default redirect_uri has an http origin; set authn.http.publicOrigin, or behind a TLS proxy authn.http.trustProxy (or http.trustProxy), or the provider redirectUri'
          : 'authn-oidc: authn.http.publicOrigin is an http origin, and so is the default redirect_uri; set it to the https origin the browser uses',
      );
    }
    return origin;
  }

  protected checkedOriginOf(f: RequestFacts): string | undefined {
    return checkedRequestOrigin(
      { encrypted: f.connection.encrypted, peer: f.connection.peer, host: f.host, forwardedProto: f.forwardedProto, forwardedHost: f.forwardedHost },
      // a connection built without RealIp's trust (a direct caller) trusts no proxy
      (peer) => isTrustedPeer(f.connection.proxyTrust ?? { hops: 0 }, peer),
    );
  }

  /**
   * Once per process, at a flow start: the flow cookie is host-only, so a flow started on another host than
   * `authn.http.publicOrigin`, where the default redirect_uri points, reaches its callback without it and fails.
   */
  protected warnFlowCookieHost(provider: string, f: RequestFacts): void {
    if (this.warnedFlowCookieHost) return;
    const configured = publicOriginOf(this.PublicOrigin);
    if (configured === undefined || this.Providers.strategies().get(provider)?.provider.options.redirectUri !== null) return;
    const origin = this.checkedOriginOf(f);
    // Cookies ignore scheme and port, so only the host decides whether the callback gets the cookie.
    if (origin === undefined || new URL(origin).hostname === new URL(configured).hostname) return;
    this.warnedFlowCookieHost = true;
    this.Log?.warn(
      { provider, origin, publicOrigin: configured },
      'authn-oidc: a ${provider} flow started on ${origin}, but its redirect_uri is on authn.http.publicOrigin ${publicOrigin}; the flow cookie is host-only, so the callback arrives without it and the login fails. Serve the app on publicOrigin only, have a trusted proxy send X-Forwarded-Host, or set authn.oidc.providers.${provider}.redirectUri',
    );
  }

  protected get env(): string | undefined {
    return this.Providers.env;
  }

  protected login(): Promise<OidcLogin> {
    // A failed build is not kept, so the next request retries it.
    this.flow ??= this.buildLogin().catch((e: unknown) => {
      this.flow = undefined;
      throw e;
    });
    return this.flow;
  }

  protected async buildLogin(): Promise<OidcLogin> {
    const providers = this.Providers;
    const cookies = await this.Cookies;
    return new OidcLogin({
      strategies: providers.strategies(),
      // Not injected: an eager AuthnService builds its checked neighbours, missing in apps without them.
      service: await this.Container.resolve(AuthnService),
      sessions: this.Sessions,
      redirects: providers.options.redirects,
      env: providers.env,
      sessionCookie: (h) => cookies.set(h),
      callbackPath: (p) => `/${ROUTE_PREFIX}/${encodeURIComponent(p)}/callback`,
      linker: this.Linker ?? null,
      links: this.Links ?? null,
      log: { warn: (...args: unknown[]) => this.Log?.warn(...(args as Parameters<Log['warn']>)), error: (...args: unknown[]) => this.Log?.error(...(args as Parameters<Log['error']>)) },
    });
  }
}
