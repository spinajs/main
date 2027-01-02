import { Autoinject, LazyInject } from '@spinajs/di';
import { BaseController, BasePath, Body, Middleware, NoStore, Ok, Policy, Post } from '@spinajs/http';
import type { Unauthorized } from '@spinajs/http';
import { FreshAuthCheck } from '@spinajs/authn';
import { AuthnService } from '@spinajs/authn/contracts';
import type { AuthnContext, Session } from '@spinajs/authn/contracts';

import { ActiveSession, RequestContext } from '../../args/authn.js';
import { AuthnReauthBody } from '../../dto/reauth.js';
import { unauthenticated } from '../../policies/v3/errors.js';
import { NoImpersonationPolicy } from '../../policies/v3/principal.js';
import { ActiveSessionOnly } from '../../policies/v3/session-state.js';
import { OnInvalidInput } from '../../validation/answers.js';
import { throttledPassword, uniformFailure } from '../../validation/login.js';
import { LoginAnswers } from '../login-answers.js';
import { authnFailureResponse } from '../responses.js';
import { SessionCookies } from '../../session-cookie.js';
import { AuthnSessionRateLimit } from '../../rate-limits.js';

/**
 * Fresh authentication that lasts (A13): the password re-authenticates the active session, which then moves to a new
 * id with `authenticatedAt` set to now, so FreshAuth routes pass without `reauthPassword` for
 * authn.freshAuth.maxAgeSeconds. The inline `reauthPassword` of a FreshAuth route still counts for that request only.
 * @tags Authentication
 */
@BasePath('auth')
@Middleware(NoStore)
export class AuthnReauthController extends BaseController {
  @Autoinject(SessionCookies)
  protected Cookies!: SessionCookies;

  @Autoinject(LoginAnswers)
  protected Answers!: LoginAnswers;

  @LazyInject(AuthnService)
  protected Authn!: Promise<AuthnService>;

  @LazyInject(FreshAuthCheck)
  protected Fresh!: Promise<FreshAuthCheck>;

  /**
   * Re-authenticate the session
   * Body `{ password }`. Success: the session cookie of the new id and the principal summary. 401 with the login failure body for a wrong or throttled password (no Retry-After); 403 for a pending session or an impersonation.
   * @returns {AuthnPrincipalAnswer} The principal summary of the session under its new id
   * @response 401 {AuthnUnauthorized} No session, or a wrong, malformed or throttled password
   * @response 403 {AuthnError} mfa_pending or impersonating
   * @security cookieAuth
   */
  @Post('reauth')
  @AuthnSessionRateLimit('reauth', { answer: throttledPassword })
  @Policy([ActiveSessionOnly, NoImpersonationPolicy])
  @OnInvalidInput(uniformFailure)
  public async reauth(@Body({ required: true }) body: AuthnReauthBody, @ActiveSession() session: Session, @RequestContext('reauth') ctx: AuthnContext): Promise<Ok | Unauthorized> {
    const credentials = await (await this.Fresh).passwordCredentials(session, body.password, ctx);
    if (!credentials) return authnFailureResponse();

    const authn = await this.Authn;
    const result = await authn.reauthenticateSession(session.handle, credentials, ctx);
    if (result.status === 'session_ended') throw unauthenticated('the session has ended');
    if (result.status === 'failure') return authnFailureResponse();
    const principal = await authn.principalOf(result);
    return new Ok(await this.Answers.answerFor('whoami', principal), { Coockies: [this.Cookies.set(result.session)] });
  }
}
