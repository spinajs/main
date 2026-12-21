import type { Log } from '@spinajs/log';
import { _is_string, _max_length, _try_check_arg, escapeHtml } from '@spinajs/util';
import { AUTHN_FAILURE_BODY } from '@spinajs/authn/contracts';
import type { AuthenticationResult, AuthnContext, AuthnService, Credentials, IdentityLinkStore, IdentityRef, SessionHandle, SessionIssuer } from '@spinajs/authn/contracts';

import type { OidcAppPath } from './contracts.js';
import { clearFlowCookie, decodeFlow, flowCookie, flowCookieName, flowSecrets, sessionBindingOf } from './flow/cookie.js';
import type { OidcAccountLinks } from './links.js';
import type { FlowCookie, OidcFlow } from './flow/cookie.js';
import { OIDC_ID_TOKEN_KEY } from './id-token-key.js';
import type { OidcCallbackQuery, OidcTokenCapture } from './provider.js';
import type { OidcCallbackPayload, OidcStrategy } from './strategy.js';
import type { ProviderTokenKeeper } from './tokens/keeper.js';

/** What the HTTP layer knows about the request. */
export interface OidcRequest {
  /**
   * The app's origin as the client sees it (scheme://host[:port]): `authn.http.publicOrigin`, else the request's own
   * through the trusted-proxy chain. undefined when the request gives no valid one; a flow that needs it answers 400.
   */
  readonly origin: string | undefined;
  readonly cookies: Readonly<Record<string, string | undefined>>;
  readonly query: Readonly<Record<string, unknown>>;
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

export interface OidcLoginDeps {
  readonly strategies: ReadonlyMap<string, OidcStrategy>;
  readonly service: AuthnService;
  readonly sessions: SessionIssuer;
  readonly redirects: { readonly success: OidcAppPath; readonly failure: OidcAppPath };
  readonly env: string | undefined;
  /** The session cookie for a handle the service issued (authn-http's cookie rules). */
  readonly sessionCookie: (handle: SessionHandle) => FlowCookie;
  /** The callback route path of a provider, e.g. '/auth/oidc/corp/callback'. */
  readonly callbackPath: (provider: string) => string;
  readonly log?: Pick<Log, 'warn' | 'error'>;
  /** Link routes answer 404 without it (D16). */
  readonly linker?: OidcAccountLinks | null;
  /** Finds the link a DELETE names by provider. */
  readonly links?: IdentityLinkStore | null;
  /** Keeps the token set of a provider with `access` after a login, a link and a re-authentication. */
  readonly tokens?: ProviderTokenKeeper | null;
}

/** An answer without a body that says nothing about why: the link routes' refusals. */
const NOT_FOUND: Omit<OidcAnswer, 'cookies'> = { status: 404 };
const REFUSED_BODY = Object.freeze({ error: Object.freeze({ code: 'E_LINK_REFUSED' }) });
/** No redirect URI without an origin: the client's Host (or its trusted proxy's X-Forwarded-Host) is malformed. */
const BAD_ORIGIN: OidcAnswer = Object.freeze({ status: 400, cookies: Object.freeze([]), body: Object.freeze({ error: Object.freeze({ code: 'E_OIDC_ORIGIN' }) }) });

const QUERY_KEYS = ['code', 'state', 'iss', 'error'] as const;
const MAX_QUERY_VALUE = 4096;

function callbackQueryOf(q: Readonly<Record<string, unknown>>): OidcCallbackQuery | null {
  const out: Record<string, string> = {};
  for (const k of QUERY_KEYS) {
    const v = q[k];
    if (v === undefined) continue;
    // A repeated parameter arrives as an array: refuse it rather than pick one.
    const [ok, value] = _try_check_arg(_is_string(_max_length(MAX_QUERY_VALUE)))(v, k);
    if (!ok) return null;
    out[k] = value;
  }
  return out;
}

const errorName = (err: unknown): string => (err instanceof Error ? err.name : typeof err);

/**
 * The login routes without a framework: `GET /auth/oidc/:provider` starts a flow, `/callback` completes it through
 * AuthnService, which runs the `authn.login.identified` hooks before it issues the session (D6). Every failure is one answer (D3).
 */
export class OidcLogin {
  constructor(protected readonly d: OidcLoginDeps) {}

  public async begin(provider: string, req: OidcRequest): Promise<OidcAnswer> {
    const strategy = this.d.strategies.get(provider);
    if (!strategy) return this.failure(req);
    const redirectUri = this.redirectUriOf(strategy, provider, req);
    if (redirectUri === undefined) return BAD_ORIGIN;
    try {
      const { flow, location } = await strategy.provider.begin({ redirectUri, returnTo: req.query.returnTo, mode: 'login', now: req.ctx.now });
      return { status: 302, location, cookies: [flowCookie(flow, this.d.env)] };
    } catch (err) {
      this.d.log?.warn({ provider, errorName: errorName(err) }, 'authn-oidc: could not start a login with provider ${provider}: ${errorName}');
      return this.failure(req);
    }
  }

  public async callback(provider: string, req: OidcRequest): Promise<OidcAnswer> {
    const strategy = this.d.strategies.get(provider);
    const flow = req.cookies[flowCookieName(this.d.env)];
    const query = callbackQueryOf(req.query);
    if (!strategy || typeof flow !== 'string' || query === null) return this.failure(req);

    const capture: OidcTokenCapture = {};
    const payload: OidcCallbackPayload = { flow, query, capture };
    const credentials: Credentials = { kind: 'external', provider: strategy.name, payload: payload as unknown as Record<string, unknown> };
    const mode = decodeFlow(flow)?.m;
    if (mode === 'link') {
      return this.linkCallback(strategy, credentials, capture, req);
    }
    if (mode === 'reauth') {
      return this.reauthCallback(strategy, credentials, capture, req);
    }
    let result: AuthenticationResult;
    const release = this.holdTokens(strategy, capture, flow);
    try {
      result = await this.d.service.authenticate(credentials, { ...req.ctx, purpose: 'login' });
    } catch (err) {
      this.d.log?.error({ provider, errorName: errorName(err) }, 'authn-oidc: the login with provider ${provider} failed unexpectedly: ${errorName}');
      return this.failure(req);
    } finally {
      release();
    }
    if (result.status === 'failure') return this.failure(req, result.retryAfterSeconds);

    const handle = result.status === 'success' ? result.session : result.pending;
    if (!handle) {
      // An interactive strategy always gets a session from the core; without one the browser could not stay logged in.
      return this.failure(req);
    }
    await this.keepIdToken(handle, capture);
    await this.keepLoginTokens(result, handle, strategy, capture, req.ctx);
    const returnTo = decodeFlow(flow)?.r ?? this.d.redirects.success;
    return this.moveOn(req, returnTo, [clearFlowCookie(this.d.env), this.d.sessionCookie(handle)]);
  }

  /** The login has succeeded either way: a session that cannot keep the token only loses the id_token_hint of its logout. */
  protected async keepIdToken(handle: SessionHandle, capture: OidcTokenCapture): Promise<void> {
    if (capture.idToken === undefined) return;
    try {
      await this.d.sessions.set(handle, OIDC_ID_TOKEN_KEY.name, capture.idToken);
    } catch (err) {
      this.d.log?.warn({ errorName: errorName(err) }, 'authn-oidc: the ID token could not be kept in the session: ${errorName}');
    }
  }

  /** Lets ProviderTokenLoginHook find the capture while the service runs the login. */
  protected holdTokens(strategy: OidcStrategy, capture: OidcTokenCapture, flow: string): () => void {
    return this.d.tokens?.hold(strategy.provider.name, capture, flow) ?? (() => undefined);
  }

  /** ProviderTokenLoginHook kept the set unless no hook ran (a service without a hooks runner). */
  protected async keepLoginTokens(result: Exclude<AuthenticationResult, { status: 'failure' }>, handle: SessionHandle, strategy: OidcStrategy, capture: OidcTokenCapture, ctx: AuthnContext): Promise<void> {
    if (!capture.tokens || !this.d.tokens) return;
    // v4's mfa_required carries only the pending handle: the identity is the pending session's.
    const identity = result.status === 'success' ? result.identity : await this.holderOf(handle, strategy.provider.name);
    if (identity) await this.d.tokens.keep(identity, strategy.provider, capture, ctx, 'login');
  }

  /** The identity of a session the flow issued or used; null when it cannot be read, and the flow succeeds without its tokens. */
  protected async holderOf(handle: SessionHandle, provider: string): Promise<IdentityRef | null> {
    try {
      return (await this.d.sessions.restore(handle.id))?.identity ?? null;
    } catch (err) {
      this.d.log?.warn({ provider, errorName: errorName(err) }, 'authn-oidc: the ${provider} tokens were not stored, the session could not be read: ${errorName}');
      return null;
    }
  }

  /**
   * `GET /auth/oidc/:provider/reauth`: re-authenticates the current active session at the provider (prompt=login,
   * max_age=0). The callback checks auth_time, proves the session's own identity through AuthnService.reauthenticate and
   * moves the session to a new id with a fresh authenticatedAt; a failure leaves the session as it was.
   */
  public async beginReauth(provider: string, req: OidcRequest): Promise<OidcAnswer> {
    const strategy = this.d.strategies.get(provider);
    const session = req.session;
    if (!strategy || !session || session.state !== 'active') return this.failure(req);
    const redirectUri = this.redirectUriOf(strategy, provider, req);
    if (redirectUri === undefined) return BAD_ORIGIN;
    try {
      const { flow, location } = await strategy.provider.begin({ redirectUri, returnTo: req.query.returnTo, mode: 'reauth', sessionHash: sessionBindingOf(session.id), now: req.ctx.now });
      return { status: 302, location, cookies: [flowCookie(flow, this.d.env)] };
    } catch (err) {
      this.d.log?.warn({ provider, errorName: errorName(err) }, 'authn-oidc: could not start a re-authentication with provider ${provider}: ${errorName}');
      return this.failure(req);
    }
  }

  /** A reauth flow's callback: the session that started it must come back; a failure leaves it as it was. */
  protected async reauthCallback(strategy: OidcStrategy, credentials: Credentials, capture: OidcTokenCapture, req: OidcRequest): Promise<OidcAnswer> {
    const flow = decodeFlow((credentials as { payload?: { flow?: unknown } }).payload?.flow);
    const hop = this.sessionHop(strategy, flow, req, true);
    if (hop) return hop;
    const session = req.session;
    if (!flow || !session || session.state !== 'active' || flow.h !== sessionBindingOf(session.id)) return this.failure(req);
    const ctx: AuthnContext = { ...req.ctx, purpose: 'reauth', session };
    let next: SessionHandle;
    try {
      if (!(await this.d.service.reauthenticate(session, credentials, ctx))) return this.failure(req);
      next = await this.d.sessions.reissue(session, { authenticatedAt: ctx.now });
    } catch (err) {
      this.d.log?.warn({ strategy: strategy.name, errorName: errorName(err) }, 'authn-oidc: the re-authentication with ${strategy} failed: ${errorName}');
      return this.failure(req);
    }
    // The reissued session carries the login's ID token over; the newer one is the better id_token_hint.
    await this.keepIdToken(next, capture);
    const holder = this.d.tokens ? await this.holderOf(next, strategy.provider.name) : null;
    if (holder) await this.d.tokens?.keep(holder, strategy.provider, capture, ctx, 'reauth');
    return this.moveOn(req, flow.r ?? this.d.redirects.success, [clearFlowCookie(this.d.env), this.d.sessionCookie(next)]);
  }

  /**
   * `POST /auth/oidc/:provider/link`: starts a flow bound to the current active session (D16). A POST, so authn-http's
   * origin check (A22) guards it; a cross-site start would let another site link its own account to this session's
   * identity (account-linking CSRF), whatever SameSite the session cookie has.
   */
  public async beginLink(provider: string, req: OidcRequest): Promise<OidcAnswer> {
    const strategy = this.d.strategies.get(provider);
    if (!strategy || !this.d.linker) return { ...NOT_FOUND, cookies: [] };
    const session = req.session;
    if (!session || session.state !== 'active') return this.failure(req);
    if (req.fetchSite !== undefined && req.fetchSite !== 'same-origin' && req.fetchSite !== 'none') return this.failure(req);
    const redirectUri = this.redirectUriOf(strategy, provider, req);
    if (redirectUri === undefined) return BAD_ORIGIN;
    try {
      const { flow, location } = await strategy.provider.begin({ redirectUri, mode: 'link', sessionHash: sessionBindingOf(session.id), now: req.ctx.now });
      return { status: 302, location, cookies: [flowCookie(flow, this.d.env)] };
    } catch (err) {
      this.d.log?.warn({ provider, errorName: errorName(err) }, 'authn-oidc: could not start linking with provider ${provider}: ${errorName}');
      return this.failure(req);
    }
  }

  /** The provider's own `redirectUri`, else the callback route on the request's origin; undefined without an origin. */
  protected redirectUriOf(strategy: OidcStrategy, provider: string, req: OidcRequest): string | undefined {
    const own = strategy.provider.options.redirectUri;
    if (own !== null) return own;
    return req.origin === undefined ? undefined : `${req.origin}${this.d.callbackPath(provider)}`;
  }

  /** A link flow's callback: the same session must come back, then the link service decides (fresh auth, A19). */
  protected async linkCallback(strategy: OidcStrategy, credentials: Credentials, capture: OidcTokenCapture, req: OidcRequest): Promise<OidcAnswer> {
    const session = req.session;
    const hop = this.sessionHop(strategy, decodeFlow((credentials as { payload?: { flow?: unknown } }).payload?.flow), req, Boolean(this.d.linker));
    if (hop) return hop;
    if (!this.d.linker || !session || session.state !== 'active') return this.failure(req);
    const ctx: AuthnContext = { ...req.ctx, purpose: 'link', session };
    try {
      const external = await strategy.verifyLink(credentials, sessionBindingOf(session.id), ctx);
      const linked = await this.d.linker.link(session, external, ctx);
      if (!linked.ok) return this.failure(req);
    } catch (err) {
      this.d.log?.warn({ strategy: strategy.name, errorName: errorName(err) }, 'authn-oidc: linking with ${strategy} failed: ${errorName}');
      return this.failure(req);
    }
    const holder = this.d.tokens ? await this.holderOf(session, strategy.provider.name) : null;
    if (holder) await this.d.tokens?.keep(holder, strategy.provider, capture, ctx, 'link');
    return this.moveOn(req, this.d.redirects.success, [clearFlowCookie(this.d.env)]);
  }

  /**
   * The Strict session cookie does not come with the cross-site arrival of a callback that needs the session; one
   * same-site hop brings it, before anything is consumed. Null when no hop is due.
   */
  protected sessionHop(strategy: OidcStrategy, flow: OidcFlow | null, req: OidcRequest, enabled: boolean): OidcAnswer | null {
    const ours = flow !== null && typeof req.query.state === 'string' && req.query.state === flowSecrets(flow).state;
    if (req.session || !enabled || !ours || !req.navigation || req.query.bounce !== undefined) return null;
    const again = new URLSearchParams();
    for (const k of QUERY_KEYS) {
      const v = req.query[k];
      if (typeof v === 'string') again.set(k, v);
    }
    again.set('bounce', '1');
    return { status: 200, cookies: [], html: refreshPage(`${this.d.callbackPath(strategy.provider.name)}?${again.toString()}`) };
  }

  /** Success: a browser gets the same-site refresh page, any other client a 303. */
  protected moveOn(req: OidcRequest, target: string, cookies: readonly FlowCookie[]): OidcAnswer {
    return req.navigation ? { status: 200, cookies, html: refreshPage(target) } : { status: 303, location: target, cookies };
  }

  /** `DELETE /auth/oidc/:provider/link`: removes the current identity's link of this provider unless it is the last credential. */
  public async unlink(provider: string, req: OidcRequest): Promise<OidcAnswer> {
    const strategy = this.d.strategies.get(provider);
    if (!strategy || !this.d.linker || !this.d.links) return { ...NOT_FOUND, cookies: [] };
    const session = req.session;
    const restored = session && session.state === 'active' ? await this.d.sessions.restore(session.id) : null;
    if (!session || !restored) return { status: 401, cookies: [], body: AUTHN_FAILURE_BODY };
    try {
      const subject = typeof req.query.subject === 'string' ? req.query.subject : undefined;
      const mine = (await this.d.links.list(restored.identity)).filter((l) => l.provider === strategy.name && (subject === undefined || l.subject === subject));
      if (mine.length === 0) return { ...NOT_FOUND, cookies: [] };
      // Several subjects of one provider: the caller names the one to remove.
      if (mine.length > 1) return { status: 409, cookies: [], body: REFUSED_BODY };
      const out = await this.d.linker.unlink(session, mine[0].id, { ...req.ctx, purpose: 'link', session });
      return out.ok ? { status: 204, cookies: [] } : { status: 403, cookies: [], body: REFUSED_BODY };
    } catch (err) {
      this.d.log?.error({ strategy: strategy.name, errorName: errorName(err) }, 'authn-oidc: unlinking ${strategy} failed: ${errorName}');
      return { status: 403, cookies: [], body: REFUSED_BODY };
    }
  }

  /** D3: one answer for every failure; a browser goes to the failure page with no reason in the URL. */
  public failure(req: Pick<OidcRequest, 'navigation'>, retryAfterSeconds?: number): OidcAnswer {
    return oidcFailure(req.navigation, this.d.redirects.failure, this.d.env, retryAfterSeconds);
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
