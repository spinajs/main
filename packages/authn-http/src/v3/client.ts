import { InvalidOperation } from '@spinajs/exceptions';
import type { Request } from '@spinajs/http';
import type { Principal, Session, SessionHandle, SessionIssuer } from '@spinajs/authn/contracts';
import { SESSION_IP_KEY, SESSION_USER_AGENT_KEY } from '@spinajs/authn-session';

import { unauthenticated } from '../policies/v3/errors.js';

// A client sends the user agent, so the stored copy is bounded.
const USER_AGENT_CAP = 512;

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

export function clientOf(req: Request): AuthnClientContext {
  const ip: unknown = req.storage?.ClientIp;
  const userAgent: unknown = req.headers?.['user-agent'];
  const session = req.storage?.AuthnSession ?? undefined;
  const principal = req.storage?.AuthnPrincipal ?? undefined;
  return {
    ...(typeof ip === 'string' ? { ip } : {}),
    ...(typeof userAgent === 'string' ? { userAgent } : {}),
    ...(session ? { session } : {}),
    ...(principal ? { principal } : {}),
  };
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

/** Stores the client ip and user agent that GET /user/sessions shows (the issuer takes no request context, N2). */
export async function stampClient(sessions: SessionIssuer, handle: SessionHandle, client: Pick<AuthnClientContext, 'ip' | 'userAgent'>): Promise<void> {
  const { ip, userAgent } = client;
  if (typeof ip === 'string' && ip !== '') await onLiveSession(() => sessions.set(handle, SESSION_IP_KEY, ip));
  if (typeof userAgent === 'string' && userAgent !== '') await onLiveSession(() => sessions.set(handle, SESSION_USER_AGENT_KEY, userAgent.slice(0, USER_AGENT_CAP)));
}
