import { BasePolicy } from '@spinajs/http';
import type { IController, IRoute, Request } from '@spinajs/http';
import type { Session } from '@spinajs/authn/contracts';

import { refused, unauthenticated } from './errors.js';

// `pendingSession` is the whole rule of a policy and of a route argument, `currentSession` is a part of both. `activeSession`
// serves the argument only: `ActiveSessionOnly` answers `mfa_pending`, which tells the client to finish its login.

/** `session`, pending or active, or 401 without one. */
export function currentSession(session: Session | null | undefined): Session {
  if (!session) throw unauthenticated('this route needs a session');
  return session;
}

/** `session` while it waits for its second factor, or 401 without one and 403 `mfa_not_pending` for an active one. */
export function pendingSession(session: Session | null | undefined): Session {
  if (!session) throw unauthenticated('this route needs a pending session');
  if (session.handle.state !== 'pending') throw refused('mfa_not_pending', 'this session needs no second factor');
  return session;
}

/** `session` when it is active, and of a user with `identity: 'user'`, or 403 `session_required`. */
export function activeSession(session: Session | null | undefined, identity?: 'user'): Session {
  if (session?.handle.state !== 'active') throw refused('session_required', 'this route needs a session');
  if (identity !== undefined && session.identity.type !== identity) throw refused('session_required', `this route needs the session of a ${identity}`);
  return session;
}

/** `session`, or 401 without one and 403 `impersonating` for an impersonation, which must not challenge its target. */
export function ownSession(session: Session | null | undefined): Session {
  const own = currentSession(session);
  if (own.impersonator) throw refused('impersonating', 'the second factor belongs to the impersonated user');
  return own;
}

// Policies, and not only the arguments: they answer before the rate limit and before the body is validated.

/** 401 without a session, 403 `mfa_not_pending` for an active one: the routes that complete a pending login. */
export class PendingSessionOnly extends BasePolicy {
  public isEnabled(_action: IRoute, _instance: IController): boolean {
    return true;
  }

  public async execute(req: Request, _action: IRoute, _instance: IController): Promise<void> {
    pendingSession(req.storage.AuthnSession);
  }
}

/** 401 without a session, 403 `impersonating` for an impersonation: the routes that challenge the caller's own second factor. */
export class OwnSessionOnly extends BasePolicy {
  public isEnabled(_action: IRoute, _instance: IController): boolean {
    return true;
  }

  public async execute(req: Request, _action: IRoute, _instance: IController): Promise<void> {
    ownSession(req.storage.AuthnSession);
  }
}

/** 401 without a session, 403 `mfa_pending` for a pending one: the routes that raise an active session. */
export class ActiveSessionOnly extends BasePolicy {
  public isEnabled(_action: IRoute, _instance: IController): boolean {
    return true;
  }

  public async execute(req: Request, _action: IRoute, _instance: IController): Promise<void> {
    if (currentSession(req.storage.AuthnSession).handle.state !== 'active') throw refused('mfa_pending', 'complete the pending second factor instead');
  }
}
