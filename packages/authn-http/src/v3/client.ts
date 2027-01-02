import { InvalidOperation } from '@spinajs/exceptions';
import type { Request } from '@spinajs/http';
import type { AuthnContext, Principal, Session, SessionHandle } from '@spinajs/authn/contracts';

import { unauthenticated } from '../policies/v3/errors.js';

/**
 * What `@ClientContext()` resolves to: the caller as the global middlewares left it. `ip` is ClientIp (the
 * trusted-proxy chain, A05), never Express's ip; `session` includes a pending one, so it is not authentication: only
 * `principal.authenticated` is.
 */
export interface AuthnClientContext {
  readonly ip?: string;
  readonly userAgent?: string;
  readonly session?: Session;
  readonly principal?: Principal;
}

/** `ip` and `userAgent`, each kept only when it is a string. */
export function addressOf(ip: unknown, userAgent: unknown): Pick<AuthnClientContext, 'ip' | 'userAgent'> {
  return { ...(typeof ip === 'string' ? { ip } : {}), ...(typeof userAgent === 'string' ? { userAgent } : {}) };
}

export function clientOf(req: Request): AuthnClientContext {
  const session = req.storage?.AuthnSession ?? undefined;
  const principal = req.storage?.AuthnPrincipal ?? undefined;
  return {
    ...addressOf(req.storage?.ClientIp, req.headers?.['user-agent']),
    ...(session ? { session } : {}),
    ...(principal ? { principal } : {}),
  };
}

export function contextOf(client: AuthnClientContext, purpose: AuthnContext['purpose'], session?: SessionHandle): AuthnContext {
  return { ...addressOf(client.ip, client.userAgent), now: new Date(), purpose, ...(session ? { session } : {}) };
}

/**
 * Runs `step` against the issuer; the session vanishing meanwhile (logout or ban in parallel) is the caller's session
 * having ended, a 401, not a server error.
 */
export async function onLiveSession<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (err) {
    if (err instanceof InvalidOperation) throw unauthenticated('the session has ended');
    throw err;
  }
}
