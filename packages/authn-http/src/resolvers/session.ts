import { Autoinject, Container, LazyInject, PerChildInstance } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { AuthnImpersonationService, IdentityStatusCheck, activeRoleCeiling } from '@spinajs/authn';
import { PrincipalFactory } from '@spinajs/authn/contracts';
import type { AuthnContext, Credentials, IdentityRef, Principal, Session } from '@spinajs/authn/contracts';
import type { Request } from '@spinajs/http';

import { AuthnPrincipalResolver } from '../api.js';

export { ACTIVE_ROLE_KEY } from '@spinajs/authn';

/** `principal` of `session`, narrowed by the session's role switch (D14): the principal every request on it resolves to. */
export async function narrowedBySwitch(container: IContainer, session: Pick<Session, 'identity' | 'facts' | 'activeRole'>, principal: Principal): Promise<Principal> {
  const ceiling = activeRoleCeiling(session);
  if (!ceiling) return principal;
  const factory = await container.resolve(PrincipalFactory);
  return factory.principalOf(session.identity, session.facts, { ceiling });
}

/**
 * Order 100: req.storage.AuthnSession. Pending ⇒ null (D25, A09). Otherwise the session's user with its authn facts,
 * and ceiling.roles = [ActiveRole] after a role switch (D14). When the session yields no principal because its
 * subject or impersonator is banned, inactive or deleted, every session of that identity ends (SR-06).
 */
@PerChildInstance()
export class SessionPrincipalResolver extends AuthnPrincipalResolver {
  public readonly order: number = 100;

  @Autoinject(Container)
  protected Container!: IContainer;

  // Lazy, as the store: an eager one builds its checked neighbours, missing in apps without them.
  @LazyInject(AuthnImpersonationService)
  protected Impersonation!: Promise<AuthnImpersonationService>;

  @LazyInject(IdentityStatusCheck)
  protected Status!: Promise<IdentityStatusCheck>;

  public async resolve(req: Request, _credentials: Credentials | null, ctx: AuthnContext): Promise<Principal | null | undefined> {
    const session = req.storage.AuthnSession;
    if (!session) return undefined;
    return this.principalOfSession(session, ctx);
  }

  /** The principal of a restored session without an http request: `@spinajs/authn-http/socket` resolves socket sessions with it. */
  public async principalOfSession(session: Session, ctx: AuthnContext): Promise<Principal | null> {
    if (session.handle.state !== 'active') return null;

    const impersonation = await this.Impersonation;
    const principal = await impersonation.principalOf(session, ctx);
    if (!principal) {
      await this.endRefused(session, impersonation);
      return null;
    }

    return narrowedBySwitch(this.Container, session, principal);
  }

  /** authn-http cannot see the users lifecycle actions, so a refused status found here ends the identity's sessions (N8a-D4). */
  protected async endRefused(session: Session, impersonation: AuthnImpersonationService): Promise<void> {
    const status = await this.Status;
    const subjects: IdentityRef[] = [session.identity, ...(session.facts.impersonator ? [session.facts.impersonator] : [])];
    for (const subject of subjects) {
      if (await status.refusal(subject)) await impersonation.endFor({ type: subject.type, id: subject.id });
    }
  }
}
