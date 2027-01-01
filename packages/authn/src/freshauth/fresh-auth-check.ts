import { AsyncService, Autoinject, PerChildInstance } from '@spinajs/di';
import { AutoinjectNamedService, Config } from '@spinajs/configuration';
import { _is_string, _non_empty, _try_check_arg } from '@spinajs/util';

import type { AuthnContext, Credentials, IdentityRef } from '../contracts/credentials.js';
import { isFresh, isMfaFresh } from '../contracts/fresh.js';
import { MfaPolicy } from '../contracts/mfa.js';
import type { AuthnFacts } from '../contracts/principal.js';
import { AuthnService } from '../contracts/service.js';
import { SessionIssuer } from '../contracts/session.js';
import type { SessionHandle } from '../contracts/session.js';
import { MFA_POLICY_SERVICE } from '../flow/select-policy.js';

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

  /** `reauth` is verified only when the session is not fresh. */
  public async check(session: SessionHandle, ctx: AuthnContext, reauth?: Credentials): Promise<boolean> {
    const [ok, id] = _try_check_arg(_is_string(_non_empty()))((session as Partial<SessionHandle> | null | undefined)?.id, 'session.id');
    if (!ok) return false;
    const stored = await this.Sessions.restore(id);
    if (!stored || stored.handle.state !== 'active' || stored.facts.impersonator !== undefined) return false;
    if (await this.needsMfa(stored.identity, stored.facts, ctx.now)) return false;
    if (isFresh(stored.facts, ctx.now, this.MaxAgeSeconds)) return true;
    return reauth !== undefined && (await this.Authn.reauthenticate(session, reauth, ctx));
  }
}
