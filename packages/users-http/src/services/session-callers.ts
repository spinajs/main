import { Authenticated, NoImpersonationPolicy, NoTokenAuthPolicy } from '@spinajs/authn-http';
import type { AuthnContext } from '@spinajs/authn/contracts';
import type { Request } from '@spinajs/http';

export { NO_STORE } from '@spinajs/http';

/**
 * The callers of authn-http's credential admin routes and of its `POST /user/tokens`: a session (no token, key or
 * signature) that is not impersonating. Goes in `@Access`'s `also` (AND), never in a separate `@Policy` group (OR).
 */
export const SESSION_CALLER = [Authenticated, NoTokenAuthPolicy, NoImpersonationPolicy];

/** The caller's ip and user agent as authn audits them; a value the request does not have is left out. */
export function auditClient(req: Request): Pick<AuthnContext, 'ip' | 'userAgent'> {
  const ip = req.storage.ClientIp;
  const userAgent = req.headers['user-agent'];
  return { ...(typeof ip === 'string' && ip !== '' ? { ip } : {}), ...(typeof userAgent === 'string' && userAgent !== '' ? { userAgent } : {}) };
}
