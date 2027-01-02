import { Autoinject } from '@spinajs/di';
import { BaseController, BasePath, Del, Get, NotFound, Ok, Param, Policy } from '@spinajs/http';
import { SessionIssuer } from '@spinajs/authn/contracts';
import type { AuthnContext, Session } from '@spinajs/authn/contracts';
import { fieldSchema, sessionHandleField } from '@spinajs/authn/schemas';

import { ActiveSession, RequestContext } from '../../args/authn.js';
import { OnInvalidInput } from '../../validation/answers.js';
import { Authenticated, NoImpersonationPolicy, NoTokenAuthPolicy } from '../index.js';
import { NO_STORE, authnClearedSessionCookie, refusedByHook } from '../responses.js';
import { SessionEnder } from '../session-ender.js';

const SESSION_HANDLE_PARAM = fieldSchema('authn.param.sessionHandle', sessionHandleField);

const sessionNotFound = (): NotFound => new NotFound({ error: 'session_not_found', message: 'No such session' });

/**
 * The caller's own sessions: list them, end one, end all others (A08; design §22.11). Needs a session principal; a
 * per-request credential has no session to manage. Rows carry the issuer's one-way handle, never an id or storage key.
 * Refused while impersonating: the impersonator acts as the target and must neither see the target's devices nor end
 * its sessions. The target, in its own list, sees the impersonation session (N2).
 * @tags Sessions
 */
@BasePath('user')
@Policy([Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy])
export class AuthnSessionsController extends BaseController {
  @Autoinject(SessionIssuer)
  protected Sessions!: SessionIssuer;

  @Autoinject(SessionEnder)
  protected Ender!: SessionEnder;

  /**
   * List own sessions
   * Newest first; `Current` marks the one making the request. Sessions in which someone impersonates the caller are
   * listed too, with the impersonator's ip and user agent.
   * @returns {AuthnSessionEntry[]} The own sessions, newest first
   * @security cookieAuth
   */
  @Get('sessions')
  public async list(@ActiveSession() session: Session) {
    const rows = await this.Sessions.list(session.identity, { current: session.handle });
    const entries = [...rows]
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((r) => ({
        Handle: r.handle,
        Created: r.createdAt.toISOString(),
        LastSeen: r.lastSeenAt.toISOString(),
        ...(r.ip !== undefined ? { Ip: r.ip } : {}),
        ...(r.userAgent !== undefined ? { UserAgent: r.userAgent } : {}),
        Current: r.current === true,
      }));
    return new Ok(entries, { Headers: [NO_STORE] });
  }

  /**
   * Revoke one session
   * Ends the own session with that handle; ending the current one logs the caller out. 404 for any other handle; 403
   * `action_refused` with the hook's code when an `authn.sessions.revoke` hook refuses.
   * @response 403 {AuthnError} action_refused (with `code`) when an `authn.sessions.revoke` hook refuses
   * @response 404 {AuthnError} session_not_found
   * @security cookieAuth
   */
  @Del('sessions/:handle')
  @OnInvalidInput(sessionNotFound)
  public async revoke(@ActiveSession() session: Session, @RequestContext('request') ctx: AuthnContext, @Param(SESSION_HANDLE_PARAM) handle: string) {
    try {
      if (!(await this.Ender.revokeOwn(session.identity, handle, ctx))) return sessionNotFound();
    } catch (err) {
      return refusedByHook(err, 'authn.sessions.revoke');
    }
    const current = handle === session.facts.sessionHandle;
    return new Ok(null, { Coockies: current ? [authnClearedSessionCookie(this._cfg)] : [], Headers: [NO_STORE] });
  }

  /**
   * Revoke every other session
   * Ends all own sessions but the current one. 403 `action_refused` with the hook's code when an `authn.sessions.revoke`
   * hook refuses.
   * @returns {AuthnSessionsRevoked} The count of ended sessions
   * @response 403 {AuthnError} action_refused (with `code`) when an `authn.sessions.revoke` hook refuses
   * @security cookieAuth
   */
  @Del('sessions')
  public async revokeOthers(@ActiveSession() session: Session, @RequestContext('request') ctx: AuthnContext) {
    try {
      return new Ok({ Revoked: await this.Ender.revokeOthers(session, ctx) }, { Headers: [NO_STORE] });
    } catch (err) {
      return refusedByHook(err, 'authn.sessions.revoke');
    }
  }
}
