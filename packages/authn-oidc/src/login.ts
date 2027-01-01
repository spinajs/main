import { Autoinject, LazyInject, PerChildInstance } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { errorClassOf } from '@spinajs/exceptions';
import { Log, Logger } from '@spinajs/log';
import { escapeHtml } from '@spinajs/util';
import { AccountLinkService } from '@spinajs/authn';
import { AUTHN_FAILURE_BODY, AuthnService, IdentityLinkStore, IdentityStore, SessionIssuer } from '@spinajs/authn/contracts';
import type { AuthenticationResult, AuthnContext, Credentials, SessionHandle } from '@spinajs/authn/contracts';
import { stampClient } from '@spinajs/authn-http';
import { sessionCookie } from '@spinajs/authn-session';
import type { ISessionCookieConfig } from '@spinajs/authn-session';
import '@spinajs/authn-session/register-schema';

import { OIDC_ROUTE_PREFIX } from './dto.js';
import type { OidcBeginQuery, OidcCallbackQueryDto, OidcUnlinkQuery } from './dto.js';
import { clearFlowCookie, decodeFlow, flowCookie, flowCookieName, flowSecrets, sessionBindingOf } from './flow/cookie.js';
import type { FlowCookie, OidcFlow, OidcFlowMode } from './flow/cookie.js';
import { OIDC_ID_TOKEN_KEY } from './id-token-key.js';
import type { OidcTokenCapture } from './provider.js';
import { OidcProviders } from './providers.js';
import type { OidcCallbackPayload, OidcStrategy } from './strategy.js';

/** What the HTTP layer knows about the request. */
export interface OidcRequest {
  /**
   * The app's origin as the client sees it (scheme://host[:port]): `authn.http.publicOrigin`, else the request's own
   * through the trusted-proxy chain. undefined when the request gives no valid one; a flow that needs it answers 400.
   */
  readonly origin: string | undefined;
  /** The request's own origin, also when `origin` is the configured one: the host that keeps the flow cookie. */
  readonly ownOrigin?: string;
  readonly cookies: Readonly<Record<string, string | undefined>>;
  /** As the DTO of the route has checked it. */
  readonly query: Readonly<OidcBeginQuery & OidcCallbackQueryDto & OidcUnlinkQuery>;
  /** A browser navigation (Sec-Fetch-Mode: navigate, or Accept lists text/html): failures redirect instead of 401. */
  readonly navigation: boolean;
  readonly ctx: AuthnContext;
  /** The session the request restored (authn-http's AuthnSession), pending included; link and reauth routes need an active one. */
  readonly session?: SessionHandle | null;
  /** The Sec-Fetch-Site request header, when the browser sent one. */
  readonly fetchSite?: string;
}

/** Framework-free HTTP answer the controller maps to a response. */
export interface OidcAnswer {
  readonly status: number;
  readonly location?: string;
  readonly cookies: readonly FlowCookie[];
  /** JSON body. */
  readonly body?: unknown;
  /** An HTML page instead (status 200), sent with Cache-Control: no-store. */
  readonly html?: string;
  /** Lower-case names, e.g. retry-after of a throttled login (A02). */
  readonly headers?: Readonly<Record<string, string>>;
}

/**
 * A page that moves the browser on to an app path. The callback arrives by a cross-site navigation, and browsers keep
 * a whole redirect chain cross-site, so a SameSite=Strict session cookie set or needed there would not travel on a 303;
 * a navigation started by this same-site page carries it.
 */
function refreshPage(target: string): string {
  const t = escapeHtml(target);
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url=${t}"><title>Signing in</title></head><body><a href="${t}">Continue</a></body></html>`;
}

/** An answer without a body that says nothing about why: the link routes' refusals. */
const NOT_FOUND: OidcAnswer = Object.freeze({ status: 404, cookies: Object.freeze([]) });
const REFUSED_BODY = Object.freeze({ error: Object.freeze({ code: 'E_LINK_REFUSED' }) });
/** No redirect URI without an origin: the client's Host (or its trusted proxy's X-Forwarded-Host) is malformed. */
const BAD_ORIGIN: OidcAnswer = Object.freeze({ status: 400, cookies: Object.freeze([]), body: Object.freeze({ error: Object.freeze({ code: 'E_OIDC_ORIGIN' }) }) });

/**
 * The login routes without the HTTP layer: `GET /auth/oidc/:provider` starts a flow, `/callback` completes it through
 * AuthnService, which runs the `authn.login.identified` hooks before it issues the session. Every failure is one answer.
 */
@PerChildInstance()
export class OidcLogin {
  @Logger('authn-oidc')
  protected Log: Log;

  @Config('authn.session.cookie')
  protected SessionCookie: ISessionCookieConfig;

  @Autoinject(OidcProviders)
  protected Providers: OidcProviders;

  @Autoinject(SessionIssuer)
  protected Sessions: SessionIssuer;

  @Autoinject(IdentityLinkStore)
  protected Links: IdentityLinkStore;

  /** The link routes answer 404 without it. */
  @Autoinject(IdentityStore, { optional: true })
  protected Identities: IdentityStore | undefined;

  // Lazy, both: they build their checked neighbours, which an app that scans the OIDC controller may lack.
  @LazyInject(AuthnService)
  protected Service: AuthnService | Promise<AuthnService>;

  @LazyInject(AccountLinkService)
  protected Linker: AccountLinkService | Promise<AccountLinkService>;

  protected warnedFlowCookieHost = false;

  public async begin(provider: string, req: OidcRequest): Promise<OidcAnswer> {
    const strategy = this.Providers.strategies().get(provider);
    return strategy ? this.start('login', strategy, req) : this.failure(req);
  }

  public async callback(provider: string, req: OidcRequest): Promise<OidcAnswer> {
    const strategy = this.Providers.strategies().get(provider);
    const cookie = req.cookies[flowCookieName(this.Providers.env)];
    if (!strategy || typeof cookie !== 'string') return this.failure(req);

    const { code, state, iss, error } = req.query;
    const capture: OidcTokenCapture = {};
    const payload = { flow: cookie, query: { code, state, iss, error }, capture } satisfies OidcCallbackPayload;
    const credentials: Credentials = { kind: 'external', provider: strategy.name, payload };
    const flow = decodeFlow(cookie);
    if (flow?.m === 'link') return this.linkCallback(strategy, flow, credentials, req);
    if (flow?.m === 'reauth') return this.reauthCallback(strategy, flow, credentials, capture, req);

    const service = await this.Service;
    let result: AuthenticationResult;
    try {
      result = await service.authenticate(credentials, { ...req.ctx, purpose: 'login' });
    } catch (err) {
      this.Log.error({ provider, errorName: errorClassOf(err) }, 'authn-oidc: the login with provider ${provider} failed unexpectedly: ${errorName}');
      return this.failure(req);
    }
    if (result.status === 'failure') return this.failure(req, result.retryAfterSeconds);

    const handle = result.status === 'success' ? result.session : result.pending;
    if (!handle) {
      // An interactive strategy always gets a session from the core; without one the browser could not stay logged in.
      return this.failure(req);
    }
    await this.keepIdToken(handle, capture);
    await this.keepClient(handle, req.ctx);
    return this.moveOn(req, flow?.r ?? this.Providers.options.redirects.success, [clearFlowCookie(this.Providers.env), this.sessionCookieOf(handle)]);
  }

  /** The login has succeeded either way: a session that cannot keep the token only loses the id_token_hint of its logout. */
  protected async keepIdToken(handle: SessionHandle, capture: OidcTokenCapture): Promise<void> {
    if (capture.idToken === undefined) return;
    try {
      await this.Sessions.set(handle, OIDC_ID_TOKEN_KEY.name, capture.idToken);
    } catch (err) {
      this.Log.warn({ errorName: errorClassOf(err) }, 'authn-oidc: the ID token could not be kept in the session: ${errorName}');
    }
  }

  /** The login has succeeded either way: without them only the list of sessions shows less. */
  protected async keepClient(handle: SessionHandle, ctx: AuthnContext): Promise<void> {
    try {
      await stampClient(this.Sessions, handle, ctx);
    } catch (err) {
      this.Log.warn({ errorName: errorClassOf(err) }, 'authn-oidc: the client address and browser could not be kept in the session: ${errorName}');
    }
  }

  /**
   * `GET /auth/oidc/:provider/reauth`: re-authenticates the current active session at the provider (prompt=login,
   * max_age=0). The callback checks auth_time, proves the session's own identity through AuthnService.reauthenticate and
   * moves the session to a new id with a fresh authenticatedAt; a failure leaves the session as it was.
   */
  public async beginReauth(provider: string, req: OidcRequest): Promise<OidcAnswer> {
    const strategy = this.Providers.strategies().get(provider);
    const session = req.session;
    if (!strategy || !session || session.state !== 'active') return this.failure(req);
    return this.start('reauth', strategy, req, session);
  }

  /** A reauth flow's callback: the session that started it must come back; a failure leaves it as it was. */
  protected async reauthCallback(strategy: OidcStrategy, flow: OidcFlow, credentials: Credentials, capture: OidcTokenCapture, req: OidcRequest): Promise<OidcAnswer> {
    const hop = this.sessionHop(strategy, flow, req);
    if (hop) return hop;
    const session = req.session;
    if (!session || session.state !== 'active' || flow.h !== sessionBindingOf(session.id)) return this.failure(req);
    const ctx: AuthnContext = { ...req.ctx, purpose: 'reauth', session };
    const service = await this.Service;
    let next: SessionHandle;
    try {
      if (!(await service.reauthenticate(session, credentials, ctx))) return this.failure(req);
      next = await this.Sessions.reissue(session, { authenticatedAt: ctx.now });
    } catch (err) {
      this.Log.warn({ strategy: strategy.name, errorName: errorClassOf(err) }, 'authn-oidc: the re-authentication with ${strategy} failed: ${errorName}');
      return this.failure(req);
    }
    // The reissued session carries the login's ID token over; the newer one is the better id_token_hint.
    await this.keepIdToken(next, capture);
    return this.moveOn(req, flow.r ?? this.Providers.options.redirects.success, [clearFlowCookie(this.Providers.env), this.sessionCookieOf(next)]);
  }

  /**
   * `POST /auth/oidc/:provider/link`: starts a flow bound to the current active session. A POST, so authn-http's
   * origin check guards it; a cross-site start would let another site link its own account to this session's
   * identity (account-linking CSRF), whatever SameSite the session cookie has.
   */
  public async beginLink(provider: string, req: OidcRequest): Promise<OidcAnswer> {
    const strategy = this.Providers.strategies().get(provider);
    if (!strategy || !this.Identities) return NOT_FOUND;
    const session = req.session;
    if (!session || session.state !== 'active') return this.failure(req);
    if (req.fetchSite !== undefined && req.fetchSite !== 'same-origin' && req.fetchSite !== 'none') return this.failure(req);
    return this.start('link', strategy, req, session);
  }

  /** Starts a flow; a link or reauth flow is bound to `session`. */
  protected async start(mode: OidcFlowMode, strategy: OidcStrategy, req: OidcRequest, session?: SessionHandle): Promise<OidcAnswer> {
    const provider = strategy.provider.name;
    const redirectUri = strategy.provider.options.redirectUri ?? (req.origin === undefined ? undefined : `${req.origin}${this.callbackPath(provider)}`);
    if (redirectUri === undefined) return BAD_ORIGIN;
    if (strategy.provider.options.redirectUri === null) this.warnFlowCookieHost(provider, req);
    try {
      const { flow, location } = await strategy.provider.begin({ redirectUri, returnTo: req.query.returnTo, mode, sessionHash: session && sessionBindingOf(session.id), now: req.ctx.now });
      return { status: 302, location, cookies: [flowCookie(flow, this.Providers.env)] };
    } catch (err) {
      this.Log.warn({ provider, mode, errorName: errorClassOf(err) }, 'authn-oidc: could not start a ${mode} with provider ${provider}: ${errorName}');
      return this.failure(req);
    }
  }

  /**
   * Once: the flow cookie is host-only, so a flow started on another host than `authn.http.publicOrigin`, where the
   * default redirect_uri points, reaches its callback without it and fails.
   */
  protected warnFlowCookieHost(provider: string, { origin, ownOrigin }: OidcRequest): void {
    if (this.warnedFlowCookieHost || origin === undefined || ownOrigin === undefined) return;
    // Cookies ignore scheme and port, so only the host decides whether the callback gets the cookie.
    if (new URL(ownOrigin).hostname === new URL(origin).hostname) return;
    this.warnedFlowCookieHost = true;
    this.Log.warn(
      { provider, origin: ownOrigin, publicOrigin: origin },
      'authn-oidc: a ${provider} flow started on ${origin}, but its redirect_uri is on authn.http.publicOrigin ${publicOrigin}; the flow cookie is host-only, so the callback arrives without it and the login fails. Serve the app on publicOrigin only, have a trusted proxy send X-Forwarded-Host, or set authn.oidc.providers.${provider}.redirectUri',
    );
  }

  /** The callback route of a provider. An app that serves the routes on paths of its own overrides it. */
  protected callbackPath(provider: string): string {
    return `/${OIDC_ROUTE_PREFIX}/${encodeURIComponent(provider)}/callback`;
  }

  protected sessionCookieOf(handle: SessionHandle): FlowCookie {
    return sessionCookie(handle.id, this.SessionCookie, undefined, this.Providers.env);
  }

  /** A link flow's callback: the same session must come back, then the link service decides, which asks for fresh auth. */
  protected async linkCallback(strategy: OidcStrategy, flow: OidcFlow, credentials: Credentials, req: OidcRequest): Promise<OidcAnswer> {
    const hop = this.sessionHop(strategy, flow, req);
    if (hop) return hop;
    const session = req.session;
    if (!session || session.state !== 'active') return this.failure(req);
    const ctx: AuthnContext = { ...req.ctx, purpose: 'link', session };
    try {
      const external = await strategy.verifyLink(credentials, sessionBindingOf(session.id), ctx);
      const linked = await (await this.Linker).link(session, external, ctx);
      if (!linked.ok) return this.failure(req);
    } catch (err) {
      this.Log.warn({ strategy: strategy.name, errorName: errorClassOf(err) }, 'authn-oidc: linking with ${strategy} failed: ${errorName}');
      return this.failure(req);
    }
    return this.moveOn(req, this.Providers.options.redirects.success, [clearFlowCookie(this.Providers.env)]);
  }

  /**
   * The Strict session cookie does not come with the cross-site arrival of a callback that needs the session; one
   * same-site hop brings it, before anything is consumed. Null when no hop is due.
   */
  protected sessionHop(strategy: OidcStrategy, flow: OidcFlow, req: OidcRequest): OidcAnswer | null {
    const { code, state, iss, error, bounce } = req.query;
    if (req.session || !req.navigation || bounce !== undefined || state !== flowSecrets(flow).state) return null;
    const again = new URLSearchParams();
    for (const [k, v] of Object.entries({ code, state, iss, error, bounce: '1' })) {
      if (v !== undefined) again.set(k, v);
    }
    return { status: 200, cookies: [], html: refreshPage(`${this.callbackPath(strategy.provider.name)}?${again.toString()}`) };
  }

  /** Success: a browser gets the same-site refresh page, any other client a 303. */
  protected moveOn(req: OidcRequest, target: string, cookies: readonly FlowCookie[]): OidcAnswer {
    return req.navigation ? { status: 200, cookies, html: refreshPage(target) } : { status: 303, location: target, cookies };
  }

  /** `DELETE /auth/oidc/:provider/link`: removes the current identity's link of this provider unless it is the last credential. */
  public async unlink(provider: string, req: OidcRequest): Promise<OidcAnswer> {
    const strategy = this.Providers.strategies().get(provider);
    if (!strategy || !this.Identities) return NOT_FOUND;
    const session = req.session;
    const restored = session && session.state === 'active' ? await this.Sessions.restore(session.id) : null;
    if (!session || !restored) return { status: 401, cookies: [], body: AUTHN_FAILURE_BODY };
    try {
      const { subject } = req.query;
      const mine = (await this.Links.list(restored.identity)).filter((l) => l.provider === strategy.name && (subject === undefined || l.subject === subject));
      if (mine.length === 0) return NOT_FOUND;
      // Several subjects of one provider: the caller names the one to remove.
      if (mine.length > 1) return { status: 409, cookies: [], body: REFUSED_BODY };
      const out = await (await this.Linker).unlink(session, mine[0].id, { ...req.ctx, purpose: 'link', session });
      return out.ok ? { status: 204, cookies: [] } : { status: 403, cookies: [], body: REFUSED_BODY };
    } catch (err) {
      this.Log.error({ strategy: strategy.name, errorName: errorClassOf(err) }, 'authn-oidc: unlinking ${strategy} failed: ${errorName}');
      return { status: 403, cookies: [], body: REFUSED_BODY };
    }
  }

  /** One answer for every failure; a browser goes to the failure page with no reason in the URL. */
  public failure(req: Pick<OidcRequest, 'navigation'>, retryAfterSeconds?: number): OidcAnswer {
    return oidcFailure(req.navigation, this.Providers.options.redirects.failure, this.Providers.env, retryAfterSeconds);
  }
}

/** The one failure answer of the OIDC routes (D3): 303 to `failurePath` for a navigation, else the 401 login failure body. */
export function oidcFailure(navigation: boolean, failurePath: string, env: string | undefined, retryAfterSeconds?: number): OidcAnswer {
  const cookies = [clearFlowCookie(env)];
  const headers = retryAfterSeconds !== undefined ? { headers: { 'retry-after': String(retryAfterSeconds) } } : {};
  return navigation ? { status: 303, location: failurePath, cookies, ...headers } : { status: 401, cookies, body: AUTHN_FAILURE_BODY, ...headers };
}

/** A browser navigation (Sec-Fetch-Mode: navigate, or Accept lists text/html): its failures redirect instead of answering 401. */
export const isNavigation = (fetchMode: string | undefined, accept: string | undefined): boolean => fetchMode === 'navigate' || /\btext\/html\b/i.test(accept ?? '');
