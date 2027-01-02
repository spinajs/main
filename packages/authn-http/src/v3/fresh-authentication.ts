import { LazyInject, PerChildInstance } from '@spinajs/di';
import { FreshAuthCheck } from '@spinajs/authn';
import { PASSWORD_HARD_CAP } from '@spinajs/authn/contracts';
import type { AuthnContext, Credentials, Session } from '@spinajs/authn/contracts';
import { isNonEmptyString } from '@spinajs/util';

import { authnFailed, freshMfaRequired, refused } from '../policies/v3/errors.js';
import { ownSessionOf } from '../policies/v3/principal.js';
import type { AuthnClientContext } from './client.js';

/**
 * Asks the caller of a route for a recent login or the password, and throws the refusal. A route takes
 * `@FreshCredentials()`; an action calls this only when it finds out by itself that the request needs it, with
 * `@OnReauthFailed()` on it.
 */
@PerChildInstance()
export class FreshAuthentication {
  @LazyInject(FreshAuthCheck)
  protected Check!: Promise<FreshAuthCheck>;

  /**
   * The credentials of `password` once they re-authenticated the session of the caller, or undefined for a login at most
   * `maxAgeSeconds` old (default `authn.freshAuth.maxAgeSeconds`), which needs none. Counted in the reauth throttle.
   * 401 without a principal, and the login failure after a failed or throttled re-authentication; 403 for a per-request
   * principal, an impersonation (never fresh) or an old login without a password. Under `authn.freshAuth.requireMfa` a
   * caller enrolled in an MFA step gets 403 `fresh_mfa_required` first, unless it answered a step within the same age.
   */
  public async confirm(client: AuthnClientContext, password: unknown, ctx: AuthnContext, maxAgeSeconds?: number): Promise<Credentials | undefined> {
    const { session } = ownSessionOf(client);
    const answer = await (await this.Check).confirm(session, password, ctx, maxAgeSeconds);
    if (answer.ok) return answer.credentials;
    if (answer.code === 'reauth_failed') throw authnFailed();
    if (answer.code === 'fresh_mfa_required') throw freshMfaRequired();
    throw refused(answer.code, 'this route needs a recent login or the password');
  }

  /**
   * Throws 403 `fresh_mfa_required` for a caller enrolled in an MFA step that answered none lately, whatever
   * `authn.freshAuth.requireMfa` says. A caller enrolled in none passes: it could never meet the rule.
   */
  public async confirmMfa(client: AuthnClientContext, now: Date): Promise<void> {
    const { session } = ownSessionOf(client);
    if (await (await this.Check).lacksRecentMfa(session.identity, session.facts, now)) throw freshMfaRequired();
  }

  /**
   * The credentials of `password` for a service that verifies them itself, so that one request costs one attempt.
   * undefined without a password or for a pending session: the service then asks for a recent login. Throws the login
   * failure for a password that can never verify, an over-long one of a pending session included.
   */
  public async unverified(session: Session, password: unknown, ctx: AuthnContext): Promise<Credentials | undefined> {
    if (!isNonEmptyString(password)) return undefined;
    if (password.length <= PASSWORD_HARD_CAP && session.handle.state !== 'active') return undefined;
    const credentials = await (await this.Check).passwordCredentials(session, password, ctx);
    if (!credentials) throw authnFailed();
    return credentials;
  }
}
