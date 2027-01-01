import { Autoinject, LazyInject, PerChildInstance } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { errorClassOf } from '@spinajs/exceptions';
import { Log, Logger } from '@spinajs/log';
import { escapeHtml } from '@spinajs/util';
import { AccountLinkService } from '@spinajs/authn';
import { AuthnService, IdentityLinkStore, IdentityStore, SessionIssuer } from '@spinajs/authn/contracts';
import type { AuthnContext, Credentials, SessionHandle } from '@spinajs/authn/contracts';
import { authnFailureResponse, stampClient } from '@spinajs/authn-http';
import { sessionCookie } from '@spinajs/authn-session';
import type { ISessionCookieConfig } from '@spinajs/authn-session';
import '@spinajs/authn-session/register-schema';
import { BadRequestResponse, BufferResponse, Conflict, ForbiddenResponse, HTTP_STATUS_CODE, NO_STORE, NoContent, NotFound, Redirect } from '@spinajs/http';
import type { ICookie, IResponseOptions, Response } from '@spinajs/http';

import { OIDC_ROUTE_PREFIX } from './dto.js';
import type { OidcBeginQuery, OidcCallbackQueryDto, OidcUnlinkQuery } from './dto.js';
import { failureResponse } from './failure.js';
import { clearFlowCookie, decodeFlow, flowCookie, flowCookieName, flowSecrets, sessionBindingOf } from './flow/cookie.js';
import type { OidcFlow, OidcFlowMode } from './flow/cookie.js';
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

const answering = (cookies: ICookie[] = []): IResponseOptions => ({ Headers: [NO_STORE], Coockies: cookies });

/**
 * A page that moves the browser on to an app path. The callback arrives by a cross-site navigation, and browsers keep
 * a whole redirect chain cross-site, so a SameSite=Strict session cookie set or needed there would not travel on a 303;
 * a navigation started by this same-site page carries it.
 */
function refreshPage(target: string, cookies: ICookie[] = []): Response {
  const t = escapeHtml(target);
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url=${t}"><title>Signing in</title></head><body><a href="${t}">Continue</a></body></html>`;
  return new BufferResponse(Buffer.from(html), 'text/html; charset=utf-8', answering(cookies));
}

/** Says nothing about why: an unknown provider, no IdentityStore or no such link. */
const notFound = (): Response => new NotFound(null, answering());
const refusedLink = (): Response => new ForbiddenResponse({ error: { code: 'E_LINK_REFUSED' } }, answering());
/** No redirect URI without an origin: the client's Host (or its trusted proxy's X-Forwarded-Host) is malformed. */
const badOrigin = (): Response => new BadRequestResponse({ error: { code: 'E_OIDC_ORIGIN' } }, answering());

/**
 * The routes of an OIDC login: `GET /auth/oidc/:provider` starts a flow, `/callback` completes it through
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

  public async begin(provider: string, req: OidcRequest): Promise<Response> {
    const strategy = this.Providers.strategies().get(provider);
    return strategy ? this.start('login', strategy, req) : this.failure(req);
  }

  public async callback(provider: string, req: OidcRequest): Promise<Response> {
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
    const result = await this.attempt('the login', strategy, () => service.authenticate(credentials, { ...req.ctx, purpose: 'login' }), 'error');
    if (!result) return this.failure(req);
    if (result.status === 'failure') return this.failure(req, result.retryAfterSeconds);

    const handle = result.status === 'success' ? result.session : result.pending;
    if (!handle) {
      // An interactive strategy always gets a session from the core; without one the browser could not stay logged in.
      return this.failure(req);
    }
    await this.keepIdToken(strategy, handle, capture);
    // The login has succeeded either way: without them only the list of sessions shows less.
    await this.attempt('keeping the client address and browser', strategy, () => stampClient(this.Sessions, handle, req.ctx));
    return this.moveOn(req, flow?.r ?? this.Providers.options.redirects.success, [clearFlowCookie(this.Providers.env), this.sessionCookieOf(handle)]);
  }

  /** What `run` answers; undefined when it throws, which is logged by the class of the error only. */
  protected async attempt<T>(step: string, strategy: OidcStrategy, run: () => Promise<T>, level: 'warn' | 'error' = 'warn'): Promise<T | undefined> {
    try {
      return await run();
    } catch (err) {
      this.Log[level]({ step, strategy: strategy.name, errorName: errorClassOf(err) }, 'authn-oidc: ${step} failed for ${strategy}: ${errorName}');
      return undefined;
    }
  }

  /** The login has succeeded either way: a session that cannot keep the token only loses the id_token_hint of its logout. */
  protected async keepIdToken(strategy: OidcStrategy, handle: SessionHandle, { idToken }: OidcTokenCapture): Promise<void> {
    if (idToken !== undefined) await this.attempt('keeping the ID token', strategy, () => this.Sessions.set(handle, OIDC_ID_TOKEN_KEY.name, idToken));
  }

  /**
   * `GET /auth/oidc/:provider/reauth`: re-authenticates the current active session at the provider (prompt=login,
   * max_age=0). The callback checks auth_time, proves the session's own identity through AuthnService.reauthenticate and
   * moves the session to a new id with a fresh authenticatedAt; a failure leaves the session as it was.
   */
  public async beginReauth(provider: string, req: OidcRequest): Promise<Response> {
    const strategy = this.Providers.strategies().get(provider);
    const session = req.session;
    if (!strategy || !session || session.state !== 'active') return this.failure(req);
    return this.start('reauth', strategy, req, session);
  }

  /** A reauth flow's callback: the session that started it must come back; a failure leaves it as it was. */
  protected async reauthCallback(strategy: OidcStrategy, flow: OidcFlow, credentials: Credentials, capture: OidcTokenCapture, req: OidcRequest): Promise<Response> {
    const hop = this.sessionHop(strategy, flow, req);
    if (hop) return hop;
    const session = req.session;
    if (!session || session.state !== 'active' || flow.h !== sessionBindingOf(session.id)) return this.failure(req);
    const ctx: AuthnContext = { ...req.ctx, purpose: 'reauth', session };
    const service = await this.Service;
    const next = await this.attempt('the re-authentication', strategy, async () => ((await service.reauthenticate(session, credentials, ctx)) ? this.Sessions.reissue(session, { authenticatedAt: ctx.now }) : null));
    if (!next) return this.failure(req);
    // The reissued session carries the login's ID token over; the newer one is the better id_token_hint.
    await this.keepIdToken(strategy, next, capture);
    return this.moveOn(req, flow.r ?? this.Providers.options.redirects.success, [clearFlowCookie(this.Providers.env), this.sessionCookieOf(next)]);
  }

  /**
   * `POST /auth/oidc/:provider/link`: starts a flow bound to the current active session. A POST, so authn-http's
   * origin check guards it; a cross-site start would let another site link its own account to this session's
   * identity (account-linking CSRF), whatever SameSite the session cookie has.
   */
  public async beginLink(provider: string, req: OidcRequest): Promise<Response> {
    const strategy = this.Providers.strategies().get(provider);
    if (!strategy || !this.Identities) return notFound();
    const session = req.session;
    if (!session || session.state !== 'active') return this.failure(req);
    if (req.fetchSite !== undefined && req.fetchSite !== 'same-origin' && req.fetchSite !== 'none') return this.failure(req);
    return this.start('link', strategy, req, session);
  }

  /** Starts a flow; a link or reauth flow is bound to `session`. */
  protected async start(mode: OidcFlowMode, strategy: OidcStrategy, req: OidcRequest, session?: SessionHandle): Promise<Response> {
    const provider = strategy.provider.name;
    const redirectUri = strategy.provider.options.redirectUri ?? (req.origin === undefined ? undefined : `${req.origin}${this.callbackPath(provider)}`);
    if (redirectUri === undefined) return badOrigin();
    if (strategy.provider.options.redirectUri === null) this.warnFlowCookieHost(provider, req);
    const begun = await this.attempt(`starting a ${mode}`, strategy, () => strategy.provider.begin({ redirectUri, returnTo: req.query.returnTo, mode, sessionHash: session && sessionBindingOf(session.id), now: req.ctx.now }));
    return begun ? new Redirect(begun.location, HTTP_STATUS_CODE.FOUND, answering([flowCookie(begun.flow, this.Providers.env)])) : this.failure(req);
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

  protected sessionCookieOf(handle: SessionHandle): ICookie {
    return sessionCookie(handle.id, this.SessionCookie, undefined, this.Providers.env);
  }

  /** A link flow's callback: the same session must come back, then the link service decides, which asks for fresh auth. */
  protected async linkCallback(strategy: OidcStrategy, flow: OidcFlow, credentials: Credentials, req: OidcRequest): Promise<Response> {
    const hop = this.sessionHop(strategy, flow, req);
    if (hop) return hop;
    const session = req.session;
    if (!session || session.state !== 'active') return this.failure(req);
    const ctx: AuthnContext = { ...req.ctx, purpose: 'link', session };
    const linked = await this.attempt('linking', strategy, async () => {
      const external = await strategy.verifyLink(credentials, sessionBindingOf(session.id), ctx);
      return (await this.Linker).link(session, external, ctx);
    });
    if (!linked?.ok) return this.failure(req);
    return this.moveOn(req, this.Providers.options.redirects.success, [clearFlowCookie(this.Providers.env)]);
  }

  /**
   * The Strict session cookie does not come with the cross-site arrival of a callback that needs the session; one
   * same-site hop brings it, before anything is consumed. Null when no hop is due.
   */
  protected sessionHop(strategy: OidcStrategy, flow: OidcFlow, req: OidcRequest): Response | null {
    const { code, state, iss, error, bounce } = req.query;
    if (req.session || !req.navigation || bounce !== undefined || state !== flowSecrets(flow).state) return null;
    const again = new URLSearchParams();
    for (const [k, v] of Object.entries({ code, state, iss, error, bounce: '1' })) {
      if (v !== undefined) again.set(k, v);
    }
    return refreshPage(`${this.callbackPath(strategy.provider.name)}?${again.toString()}`);
  }

  /** Success: a browser gets the same-site refresh page, any other client a 303. */
  protected moveOn(req: OidcRequest, target: string, cookies: ICookie[]): Response {
    return req.navigation ? refreshPage(target, cookies) : new Redirect(target, HTTP_STATUS_CODE.SEE_OTHER, answering(cookies));
  }

  /** `DELETE /auth/oidc/:provider/link`: removes the current identity's link of this provider unless it is the last credential. */
  public async unlink(provider: string, req: OidcRequest): Promise<Response> {
    const strategy = this.Providers.strategies().get(provider);
    if (!strategy || !this.Identities) return notFound();
    const session = req.session;
    const restored = session && session.state === 'active' ? await this.Sessions.restore(session.id) : null;
    if (!session || !restored) return authnFailureResponse();
    const answer = await this.attempt('unlinking', strategy, async () => {
      const { subject } = req.query;
      const mine = (await this.Links.list(restored.identity)).filter((l) => l.provider === strategy.name && (subject === undefined || l.subject === subject));
      if (mine.length === 0) return notFound();
      // Several subjects of one provider: the caller names the one to remove.
      if (mine.length > 1) return new Conflict({ error: { code: 'E_LINK_REFUSED' } }, answering());
      const out = await (await this.Linker).unlink(session, mine[0].id, { ...req.ctx, purpose: 'link', session });
      return out.ok ? new NoContent(null, answering()) : refusedLink();
    }, 'error');
    return answer ?? refusedLink();
  }

  /** One answer for every failure; a browser goes to the failure page with no reason in the URL. */
  public failure(req: Pick<OidcRequest, 'navigation'>, retryAfterSeconds?: number): Response {
    return failureResponse(req.navigation, this.Providers.options.redirects.failure, this.Providers.env, retryAfterSeconds);
  }
}

/** A browser navigation (Sec-Fetch-Mode: navigate, or Accept lists text/html): its failures redirect instead of answering 401. */
export const isNavigation = (fetchMode: string | undefined, accept: string | undefined): boolean => fetchMode === 'navigate' || /\btext\/html\b/i.test(accept ?? '');
