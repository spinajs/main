import { isFiniteNumber, isPlainObject } from '@spinajs/util';
import type { JWTPayload } from 'jose';

import { refuseToken } from '../jwks.js';
import type { OidcJwks, OidcTokenRules } from '../jwks.js';
import { isClaimText } from '../support.js';

/** The `events` member that makes a JWT a logout token (OpenID Back-Channel Logout 1.0, section 2.4). */
export const BACKCHANNEL_LOGOUT_EVENT = 'http://schemas.openid.net/event/backchannel-logout';

/** How long a logout token without `exp` is accepted after its `iat`. */
export const LOGOUT_TOKEN_MAX_AGE_SECONDS = 300;

export interface LogoutTokenClaims {
  readonly iss: string;
  readonly jti: string;
  readonly sub?: string;
  readonly sid?: string;
  /** Until when the jti stays claimed: the token's exp, or iat plus the default lifetime, plus the clock skew. */
  readonly expiresAt: Date;
}

/** Explicit typing (section 2.4); an ID token or an access token must not pass as a logout token. */
const LOGOUT_TYPES = new Set(['jwt', 'logout+jwt', 'application/jwt', 'application/logout+jwt']);

const optionalText = (v: unknown, name: string): string | undefined => (v === undefined || isClaimText(v) ? v : refuseToken(name));

/** Until when the token is live, in seconds. */
function liveUntil(c: JWTPayload, r: OidcTokenRules): number {
  const exp = c.exp ?? c.iat! + LOGOUT_TOKEN_MAX_AGE_SECONDS;
  if (!isFiniteNumber(exp)) return refuseToken('exp');
  const until = exp + r.clockSkewSeconds;
  return until > r.now.getTime() / 1000 ? until : refuseToken('expired');
}

function checkEvent(c: JWTPayload): void {
  const events = c.events;
  if (!isPlainObject(events) || !Object.hasOwn(events, BACKCHANNEL_LOGOUT_EVENT) || !isPlainObject(events[BACKCHANNEL_LOGOUT_EVENT])) refuseToken('events');
  // Section 2.4: a nonce is prohibited, so an ID token never passes as a logout token.
  if (Object.hasOwn(c, 'nonce')) refuseToken('nonce');
}

/** Section 2.6: what {@link OidcJwks.verify} checks, then typ, exp, events, no nonce, a jti, and a sub or a sid. Throws on any failure. */
export async function validateLogoutToken(token: string, jwks: OidcJwks, r: OidcTokenRules): Promise<LogoutTokenClaims> {
  const { header, claims: c } = await jwks.verify(token, r);
  const { typ } = header;
  if (typ !== undefined && !(typeof typ === 'string' && LOGOUT_TYPES.has(typ.toLowerCase()))) refuseToken('typ');
  const until = liveUntil(c, r);
  checkEvent(c);
  if (!isClaimText(c.jti)) return refuseToken('jti');
  const sub = optionalText(c.sub, 'sub');
  const sid = optionalText(c.sid, 'sid');
  if (sub === undefined && sid === undefined) refuseToken('neither sub nor sid');

  return Object.freeze({
    iss: c.iss!,
    jti: c.jti,
    ...(sub !== undefined ? { sub } : {}),
    ...(sid !== undefined ? { sid } : {}),
    expiresAt: new Date(until * 1000),
  });
}
