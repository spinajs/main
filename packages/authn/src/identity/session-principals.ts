import { AsyncService, Autoinject, PerChildInstance } from '@spinajs/di';
import { Config } from '@spinajs/configuration';

import type { AuthnContext, IdentityRef } from '../contracts/credentials.js';
import type { Session } from '../contracts/session-state.js';
import type { Principal } from '../contracts/principal.js';
import { PrincipalFactory } from '../contracts/service.js';
import { SessionIssuer } from '../contracts/session.js';
import type { SessionHandle } from '../contracts/session.js';
import { AuthnAudit } from '../audit/authn-audit.js';
import { AuthnImpersonationService } from '../impersonation/impersonation-service.js';
import { beyondLifetime } from '../support/lifetime.js';
import { IdentityStatusCheck } from './identity-status-check.js';

/** Whom a request of a session acts as, narrowed by its role switch. */
@PerChildInstance()
export class SessionPrincipals extends AsyncService {
  @Config('authn.session.expiration.maxLifetime')
  protected MaxLifetimeMinutes: number;

  @Autoinject(SessionIssuer, { check: true })
  protected Sessions: SessionIssuer;

  @Autoinject(PrincipalFactory, { check: true })
  protected Principals: PrincipalFactory;

  @Autoinject(IdentityStatusCheck)
  protected Status: IdentityStatusCheck;

  @Autoinject(AuthnImpersonationService)
  protected Impersonation: AuthnImpersonationService;

  @Autoinject(AuthnAudit)
  protected Auditor: AuthnAudit;

  /**
   * Null when the session yields no principal: it is pending, ended, past its lifetime, or its identity may not act.
   * A restored Session is used as it is, so a request does not restore (and slide) its session twice.
   */
  public async principalOf(session: Session | SessionHandle, ctx: AuthnContext): Promise<Principal | null> {
    const stored = 'handle' in session ? session : await this.Sessions.restore(session.id);
    if (stored?.handle.state !== 'active') return null;
    const principal = stored.facts.impersonator ? await this.Impersonation.principalOf(stored, ctx) : await this.ownPrincipal(stored, ctx);
    if (!principal) await this.endRefused(stored);
    return principal;
  }

  private async ownPrincipal(stored: Session, ctx: AuthnContext): Promise<Principal | null> {
    // The session that an impersonation stop hands back is a new row whose store lifetime starts again; the login bounds it.
    if (beyondLifetime(stored.facts, ctx.now, this.MaxLifetimeMinutes)) {
      await this.Sessions.revoke(stored.handle);
      const { sessionHandle } = stored.facts;
      await this.Auditor.publishIn(ctx, { type: 'session.expire', outcome: 'success', reason: 'session_lifetime', identity: { type: stored.identity.type, id: stored.identity.id }, ...(sessionHandle ? { session: sessionHandle } : {}) });
      return null;
    }
    if (await this.Status.refusal(stored.identity)) return null;
    return this.Principals.principalOf(stored.identity, stored.facts, stored.roleCeiling ? { ceiling: stored.roleCeiling } : {});
  }

  /** Nothing else tells authn about a ban made elsewhere, so a refused status found here ends every session of that identity. */
  private async endRefused(stored: Session): Promise<void> {
    const { impersonator } = stored.facts;
    const subjects: IdentityRef[] = [stored.identity, ...(impersonator ? [impersonator] : [])];
    for (const { type, id } of subjects) {
      if (await this.Status.refusal({ type, id })) await this.Sessions.revokeAll({ type, id }, { includeImpersonations: true });
    }
  }
}
