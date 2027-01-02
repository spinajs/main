import { BasePolicy } from '@spinajs/http';
import type { IController, IRoute, Request } from '@spinajs/http';
import type { AuthnFacts, Principal, Session } from '@spinajs/authn/contracts';

import { clientOf } from '../../v3/client.js';
import type { AuthnClientContext } from '../../v3/client.js';
import { refused, unauthenticated } from './errors.js';

/** The authenticated principal of the caller, or a 401. */
export function authenticatedPrincipal(client: AuthnClientContext): Principal {
  const principal = client.principal;
  if (!principal || principal.authenticated !== true) throw unauthenticated('this route needs an authenticated caller');
  return principal;
}

/** 403 `impersonating` when `principal` impersonates another user. */
export function refuseImpersonation(principal: Principal | null | undefined): void {
  if (principal?.authn?.impersonator !== undefined) throw refused('impersonating', 'this route cannot be used while impersonating another user');
}

/** Only a session principal carries its hashed session handle; a per-request credential (token, JWT, key, signature) never does. */
export const isSessionPrincipal = (principal: Principal): boolean => typeof principal.authn?.sessionHandle === 'string' && principal.authn.sessionHandle !== '';

/** The caller's active session and its facts, or the refusal of a caller that can never be fresh. */
export function ownSessionOf(client: AuthnClientContext): { authn: AuthnFacts; session: Session } {
  const principal = authenticatedPrincipal(client);
  const authn = principal.authn;
  const session = client.session;
  if (!authn || !isSessionPrincipal(principal) || session?.handle.state !== 'active') throw refused('session_required', 'fresh authentication needs a session');
  if (authn.impersonator !== undefined) throw refused('impersonating', 'no fresh authentication while impersonating another user');
  return { authn, session };
}

/** Passes when an authn principal exists; a pending (pre-MFA) session yields none and fails. */
export class Authenticated extends BasePolicy {
  public async execute(req: Request, _action: IRoute, _instance: IController): Promise<void> {
    authenticatedPrincipal(clientOf(req));
  }
}

/** Passes only when the request restored no session, active or pending. */
export class NoSession extends BasePolicy {
  public async execute(req: Request, _action: IRoute, _instance: IController): Promise<void> {
    if (req.storage.AuthnSession) throw refused('session_exists', 'this route needs a request without a session');
  }
}

/** Passes only without an authn principal; a pending session passes, so a half-finished login can start over. */
export class NotLoggedPolicy extends BasePolicy {
  public async execute(req: Request, _action: IRoute, _instance: IController): Promise<void> {
    if (req.storage.AuthnPrincipal) throw refused('already_authenticated', 'already logged in, log out first');
  }
}

/**
 * Fails when the authn principal came from a per-request credential (API token, JWT, key or signature): no credential mints or
 * manages credentials. Told apart by `authn.sessionHandle`, not by `authn.method`, which would need a list of every credential method.
 */
export class NoTokenAuthPolicy extends BasePolicy {
  public async execute(req: Request, _action: IRoute, _instance: IController): Promise<void> {
    const principal = req.storage.AuthnPrincipal;
    if (principal && !isSessionPrincipal(principal)) throw refused('session_required', 'this route needs a session, not a per-request credential');
  }
}

/** Fails while impersonating (principal.authn.impersonator is set): routes that hand out lasting credentials need the account owner. */
export class NoImpersonationPolicy extends BasePolicy {
  public async execute(req: Request, _action: IRoute, _instance: IController): Promise<void> {
    refuseImpersonation(req.storage.AuthnPrincipal);
  }
}
