import { AsyncService, Autoinject, PerChildInstance } from '@spinajs/di';
import { AutoinjectNamedService, Config } from '@spinajs/configuration';
import { isNonEmptyString } from '@spinajs/util';

import { AuthnAudit } from '../audit/authn-audit.js';
import type { AuthnContext, Credentials, IdentityRef } from '../contracts/credentials.js';
import { isFresh, isMfaFresh } from '../contracts/fresh.js';
import { IdentityStore } from '../contracts/identity.js';
import { MfaPolicy } from '../contracts/mfa.js';
import { PASSWORD_HARD_CAP } from '../contracts/password.js';
import type { AuthnFacts } from '../contracts/principal.js';
import { AuthnService } from '../contracts/service.js';
import { SessionIssuer } from '../contracts/session.js';
import type { SessionHandle } from '../contracts/session.js';
import type { Session } from '../contracts/session-state.js';
import { MFA_POLICY_SERVICE } from '../flow/select-policy.js';

export type FreshAuthCode = 'session_required' | 'fresh_mfa_required' | 'fresh_auth_required' | 'reauth_failed';

/** `credentials` are the ones it verified; absent when the login was recent. */
export type FreshAuthAnswer = { readonly ok: true; readonly credentials?: Credentials } | { readonly ok: false; readonly code: FreshAuthCode };

/**
 * Fresh authentication for sensitive actions (A13): the active session authenticated within
 * `authn.freshAuth.maxAgeSeconds`, or an inline re-authentication of its identity, which counts for this request only.
 * With `authn.freshAuth.requireMfa` an identity enrolled in an MFA step needs a recent second factor as well.
 * One per container. Not named FreshAuth: DI keys classes by name, and authn-http's route policy has that name.
 */
@PerChildInstance()
export class FreshAuthCheck extends AsyncService {
  @Config('authn.freshAuth.maxAgeSeconds')
  protected MaxAgeSeconds: number;

  @Config('authn.freshAuth.requireMfa')
  protected RequireMfa: boolean;

  @AutoinjectNamedService('authn.mfa.policy.service', MfaPolicy, MFA_POLICY_SERVICE)
  protected Policy: MfaPolicy;

  @Autoinject(SessionIssuer, { check: true })
  protected Sessions: SessionIssuer;

  @Autoinject(AuthnService)
  protected Authn: AuthnService;

  @Autoinject(IdentityStore, { check: true })
  protected Identities: IdentityStore;

  @Autoinject(AuthnAudit)
  protected Auditor: AuthnAudit;

  public get maxAgeSeconds(): number {
    return this.MaxAgeSeconds;
  }

  /**
   * True when `id` is enrolled in a step and `facts` hold no second factor verified within `maxAgeSeconds`, whatever
   * `authn.freshAuth.requireMfa` says: for an action that gives out a second factor. An identity enrolled in nothing
   * could never pass, so it is not asked.
   */
  public async lacksRecentMfa(id: IdentityRef, facts: AuthnFacts, now: Date, maxAgeSeconds: number = this.MaxAgeSeconds): Promise<boolean> {
    if (isMfaFresh(facts, now, maxAgeSeconds)) return false;
    for (const step of (await this.Policy.steps()).values()) if (await step.enrolled(id)) return true;
    return false;
  }

  /** `lacksRecentMfa` under `authn.freshAuth.requireMfa`, else false. */
  public async needsMfa(id: IdentityRef, facts: AuthnFacts, now: Date, maxAgeSeconds: number = this.MaxAgeSeconds): Promise<boolean> {
    return this.RequireMfa && (await this.lacksRecentMfa(id, facts, now, maxAgeSeconds));
  }

  /**
   * `check` for a caller that holds the restored session and the password its user sent, and tells what is missing.
   * `password` is looked at only when the login is not recent; a failed or throttled one answers `reauth_failed`.
   */
  public async confirm(stored: Session, password: unknown, ctx: AuthnContext, maxAgeSeconds: number = this.MaxAgeSeconds): Promise<FreshAuthAnswer> {
    const code = await this.missing(stored, ctx.now, maxAgeSeconds);
    if (code !== 'fresh_auth_required' || !isNonEmptyString(password)) return code ? { ok: false, code } : { ok: true };
    const reauth: AuthnContext = { ...ctx, session: stored.handle, purpose: 'reauth' };
    const credentials = await this.passwordCredentials(stored, password, reauth);
    if (!credentials || !(await this.Authn.reauthenticate(stored.handle, credentials, reauth))) return { ok: false, code: 'reauth_failed' };
    return { ok: true, credentials };
  }

  /**
   * The password credentials of the session's identity, or null after auditing why there are none: a password over
   * PASSWORD_HARD_CAP, or an identity without a login (a store defect that looks like a wrong password). `reauthenticate`
   * never sees these attempts, so it cannot audit them.
   */
  public async passwordCredentials(stored: Session, password: string, ctx: AuthnContext): Promise<Credentials | null> {
    let reason = 'password_too_long';
    if (password.length <= PASSWORD_HARD_CAP) {
      // A session carries no login. IdentityStore.findByLogin takes an email, so display's email is one; reauthenticate
      // still refuses a password whose identity is not the session's.
      const { email } = await this.Identities.display(stored.identity);
      if (isNonEmptyString(email)) return { kind: 'password', login: email, password };
      reason = 'no_login';
    }
    const { sessionHandle } = stored.facts;
    await this.Auditor.publishIn(ctx, { type: 'reauth', outcome: 'failure', reason, identity: { type: stored.identity.type, id: stored.identity.id }, ...(sessionHandle ? { session: sessionHandle } : {}) });
    return null;
  }

  /** `reauth` is verified only when the session is not fresh. */
  public async check(session: SessionHandle, ctx: AuthnContext, reauth?: Credentials): Promise<boolean> {
    const stored = await this.Sessions.restore(session.id);
    const code = stored ? await this.missing(stored, ctx.now, this.MaxAgeSeconds) : 'session_required';
    return code === null || (code === 'fresh_auth_required' && reauth !== undefined && (await this.Authn.reauthenticate(session, reauth, ctx)));
  }

  /** What `stored` lacks without a password; null when its login is recent. */
  private async missing(stored: Session, now: Date, maxAgeSeconds: number): Promise<Exclude<FreshAuthCode, 'reauth_failed'> | null> {
    if (stored.handle.state !== 'active' || stored.facts.impersonator !== undefined) return 'session_required';
    if (await this.needsMfa(stored.identity, stored.facts, now, maxAgeSeconds)) return 'fresh_mfa_required';
    return isFresh(stored.facts, now, maxAgeSeconds) ? null : 'fresh_auth_required';
  }
}
