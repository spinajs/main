import './register-schema.js';
import { hmacSha256 } from '@spinajs/util/crypto';
import { DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { configuredRateLimit } from '@spinajs/http';
import type { IMiddlewareContext, IRateLimitOptions, RateLimit } from '@spinajs/http';

import { AUTHN_HTTP_RATE_LIMITS } from './rate-limit-config.js';
import type { AuthnHttpRateLimitName } from './rate-limit-config.js';
import { throttled } from './v3/responses.js';

// Keeps this HMAC apart from every other use of the cookie secret.
const PENDING_KEY_DOMAIN = 'spinajs.authn-http.rate-limit.pending-session\0';

/**
 * The counting key of a pending session (an MFA step in progress), or undefined (count by address): an HMAC of the
 * raw session id under `secret`, so the throttle store, possibly shared, holds neither the id nor the session store's
 * own key. Without a secret it counts by address.
 */
export function pendingSessionKeyOf(ctx: Pick<IMiddlewareContext, 'storage'>, secret: unknown): string | undefined {
  const handle = ctx.storage.AuthnSession?.handle;
  if (handle?.state !== 'pending' || typeof secret !== 'string' || secret === '') return undefined;
  return `pending:${hmacSha256(secret, PENDING_KEY_DOMAIN + handle.id)}`;
}

/**
 * `pendingSessionKeyOf` under `http.cookie.secret`, the secret every instance shares, so a pending session counts on
 * one key across instances. Read from the root container, as a middleware answer has no container of its own.
 */
export function pendingSessionKey(ctx: IMiddlewareContext): string | undefined {
  return pendingSessionKeyOf(ctx, DI.get(Configuration)?.get<unknown>('http.cookie.secret'));
}

const routeLimit = configuredRateLimit('authn.http.rateLimit', AUTHN_HTTP_RATE_LIMITS, { headers: false });

/** authn's own 429 body, as a throttled verification or reset request answers. */
export const throttledRequest = throttled('too many requests, try again later');

/**
 * The shipped `@RateLimit` of an authn route, refused with authn's 429 unless `options` names another answer. A route
 * whose own throttle answers in another form gives that answer here too. No route sends `X-RateLimit-*`, which would
 * tell a refused client from a failed login.
 */
export function AuthnRateLimit(name: AuthnHttpRateLimitName, options: Pick<IRateLimitOptions, 'answer' | 'key'> = {}): ReturnType<typeof RateLimit> {
  return routeLimit(name, { answer: throttledRequest, ...options });
}
