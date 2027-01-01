import { Autoinject, Container, PerChildInstance } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { SessionPrincipals } from '@spinajs/authn';
import type { AuthnContext, Credentials, Principal, Session } from '@spinajs/authn/contracts';
import type { Request } from '@spinajs/http';

import { AuthnPrincipalResolver } from '../api.js';

/** Order 100: the principal of req.storage.AuthnSession, null for a pending session (D25, A09). */
@PerChildInstance()
export class SessionPrincipalResolver extends AuthnPrincipalResolver {
  public readonly order: number = 100;

  @Autoinject(Container)
  protected Container!: IContainer;

  public async resolve(req: Request, _credentials: Credentials | null, ctx: AuthnContext): Promise<Principal | null | undefined> {
    const session = req.storage.AuthnSession;
    if (!session) return undefined;
    return this.principalOfSession(session, ctx);
  }

  /** The principal of a restored session without an http request: `@spinajs/authn-http/socket` resolves socket sessions with it. */
  public async principalOfSession(session: Session, ctx: AuthnContext): Promise<Principal | null> {
    // Per call: SessionPrincipals needs a PrincipalFactory and an IdentityStore, which an app without sessions does not register.
    return (await this.Container.resolve(SessionPrincipals)).principalOf(session, ctx);
  }
}
