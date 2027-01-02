import { Autoinject, Container } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { BaseController, BasePath, Body, Ok, Policy, Post } from '@spinajs/http';
import type { Unauthorized } from '@spinajs/http';
import { FreshAuthCheck } from '@spinajs/authn';
import { AuthnService } from '@spinajs/authn/contracts';

import { ClientContext } from '../../args/authn.js';
import { AuthnReauthBody } from '../../dto/reauth.js';
import { refused, unauthenticated } from '../../policies/v3/errors.js';
import { ActiveSessionOnly } from '../../policies/v3/session-state.js';
import { OnInvalidInput } from '../../validation/answers.js';
import { throttledPassword, uniformFailure } from '../../validation/login.js';
import type { AuthnClientContext } from '../client.js';
import { NO_STORE, authnFailureResponse, authnSessionCookie } from '../responses.js';
import { answerFor, contextOf } from '../routes.js';
import { AuthnSessionRateLimit } from '../../rate-limits.js';

/**
 * Fresh authentication that lasts (A13): the password re-authenticates the active session, which then moves to a new
 * id with `authenticatedAt` set to now, so FreshAuth routes pass without `reauthPassword` for
 * authn.freshAuth.maxAgeSeconds. The inline `reauthPassword` of a FreshAuth route still counts for that request only.
 * @tags Authentication
 */
@BasePath('auth')
export class AuthnReauthController extends BaseController {
  @Autoinject(Container)
  protected Container!: IContainer;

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
  @Policy(ActiveSessionOnly)
  @OnInvalidInput(uniformFailure)
  public async reauth(@Body({ required: true }) body: AuthnReauthBody, @ClientContext() client: AuthnClientContext): Promise<Ok | Unauthorized> {
    const session = client.session;
    if (session?.handle.state !== 'active') throw unauthenticated('this route needs a session');
    if (session.facts.impersonator !== undefined) throw refused('impersonating', 'no re-authentication while impersonating another user');

    const ctx = contextOf(client, 'reauth', session.handle);
    const credentials = await (await this.Container.resolve(FreshAuthCheck)).passwordCredentials(session, body.password, ctx);
    if (!credentials) return authnFailureResponse();

    // Per call: an eager AuthnService builds its checked neighbours, missing in apps without them.
    const authn = await this.Container.resolve(AuthnService);
    const result = await authn.reauthenticateSession(session.handle, credentials, ctx);
    if (result.status === 'session_ended') throw unauthenticated('the session has ended');
    if (result.status === 'failure') return authnFailureResponse();
    const principal = await authn.principalOf(result);
    return new Ok(await answerFor(this.Container, 'whoami', principal), { Coockies: [authnSessionCookie(this._cfg, result.session)], Headers: [NO_STORE] });
  }
}
