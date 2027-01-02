import { compactVerify, decodeProtectedHeader } from 'jose';
import { isFiniteNumber } from '@spinajs/util';
import { AuthenticationFailed } from '@spinajs/exceptions';

import type { OidcSigningAlgorithm } from '../contracts.js';
import type { OidcJwks } from '../jwks.js';
import { MAX_SUBJECT_LENGTH } from '../claims.js';
import { isPlainObject } from '../support.js';

/** The `events` member that makes a JWT a logout token (OpenID Back-Channel Logout 1.0, section 2.4). */
export const BACKCHANNEL_LOGOUT_EVENT = 'http://schemas.openid.net/event/backchannel-logout';

/** How long a logout token without `exp` is accepted after its `iat`. */
export const LOGOUT_TOKEN_MAX_AGE_SECONDS = 300;

export interface LogoutTokenRules {
  readonly issuer: string;
  readonly issuerAliases: readonly string[];
  readonly clientId: string;
  readonly algorithms: readonly OidcSigningAlgorithm[];
  readonly clockSkewSeconds: number;
  readonly now: Date;
}

export interface LogoutTokenClaims {
  readonly iss: string;
  readonly jti: string;
  readonly sub?: string;
  readonly sid?: string;
  /** Until when the jti stays claimed: the token's exp, or iat plus the default lifetime, plus the clock skew. */
  readonly expiresAt: Date;
}

const COMPACT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const MAX_TOKEN_LENGTH = 16_384;
const MAX_JTI_LENGTH = 255;
const MAX_SID_LENGTH = 255;
/** Explicit typing (section 2.4); an ID token or an access token must not pass as a logout token. */
const LOGOUT_TYPES = new Set(['jwt', 'logout+jwt', 'application/jwt', 'application/logout+jwt']);

const isPart = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

const refuse = (what: string): never => {
  throw new AuthenticationFailed(`authn-oidc: logout token refused: ${what}`);
};

const optionalPart = (v: unknown, max: number, name: string): string | undefined => (v === undefined ? undefined : isPart(v, max) ? v : refuse(name));

/** The header checks; answers the alg and kid to verify with. */
function checkedHeader(token: string, r: LogoutTokenRules): { alg: string; kid?: string } {
  if (typeof token !== 'string' || token.length > MAX_TOKEN_LENGTH || !COMPACT.test(token)) refuse('not a signed compact JWS');
  const header = decodeProtectedHeader(token) as Record<string, unknown>;
  const { alg, kid, typ } = header;
  if (typeof alg !== 'string' || !(r.algorithms as readonly string[]).includes(alg)) return refuse('algorithm not allowed');
  if (header.crit !== undefined) refuse('crit header');
  if (kid !== undefined && typeof kid !== 'string') refuse('kid');
  if (typ !== undefined && !(typeof typ === 'string' && LOGOUT_TYPES.has(typ.toLowerCase()))) refuse('typ');
  return { alg, ...(kid !== undefined ? { kid: kid as string } : {}) };
}

async function verifiedPayload(token: string, jwks: OidcJwks, r: LogoutTokenRules): Promise<Record<string, unknown>> {
  const { alg, kid } = checkedHeader(token, r);
  const key = await jwks.key({ alg, ...(kid !== undefined ? { kid } : {}) }, r.now.getTime());
  const { payload } = await compactVerify(token, key, { algorithms: [alg] });
  let claims: unknown;
  try {
    claims = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload));
  } catch {
    return refuse('payload is not JSON');
  }
  return isPlainObject(claims) ? claims : refuse('payload is not an object');
}

function checkAudience(c: Record<string, unknown>, r: LogoutTokenRules): void {
  if (typeof c.iss !== 'string' || !(c.iss === r.issuer || r.issuerAliases.includes(c.iss))) refuse('iss');
  const aud = c.aud;
  const audiences = typeof aud === 'string' ? [aud] : Array.isArray(aud) ? aud : [];
  if (audiences.length === 0 || !audiences.every((a) => a === r.clientId)) refuse('aud');
}

/** iat, exp and nbf with the clock skew; answers until when the token is live, in seconds. */
function checkedLifetime(c: Record<string, unknown>, r: LogoutTokenRules): number {
  const now = r.now.getTime() / 1000;
  const skew = r.clockSkewSeconds;
  if (!isFiniteNumber(c.iat) || c.iat > now + skew) return refuse('iat');
  if (c.exp !== undefined && !isFiniteNumber(c.exp)) refuse('exp');
  const until = ((c.exp as number | undefined) ?? c.iat + LOGOUT_TOKEN_MAX_AGE_SECONDS) + skew;
  if (until <= now) refuse('expired');
  if (c.nbf !== undefined && (!isFiniteNumber(c.nbf) || c.nbf > now + skew)) refuse('nbf');
  return until;
}

function checkEvent(c: Record<string, unknown>): void {
  const events = c.events;
  if (!isPlainObject(events) || !Object.hasOwn(events, BACKCHANNEL_LOGOUT_EVENT) || !isPlainObject(events[BACKCHANNEL_LOGOUT_EVENT])) refuse('events');
  // Section 2.4: a nonce is prohibited, so an ID token never passes as a logout token.
  if (Object.hasOwn(c, 'nonce')) refuse('nonce');
}

/** Section 2.6: signature, iss, aud, iat, exp, events, no nonce, a jti, and a sub or a sid. Throws on any failure. */
export async function validateLogoutToken(token: string, jwks: OidcJwks, r: LogoutTokenRules): Promise<LogoutTokenClaims> {
  const c = await verifiedPayload(token, jwks, r);
  checkAudience(c, r);
  const until = checkedLifetime(c, r);
  checkEvent(c);
  if (!isPart(c.jti, MAX_JTI_LENGTH)) refuse('jti');
  const sub = optionalPart(c.sub, MAX_SUBJECT_LENGTH, 'sub');
  const sid = optionalPart(c.sid, MAX_SID_LENGTH, 'sid');
  if (sub === undefined && sid === undefined) refuse('neither sub nor sid');

  return Object.freeze({
    iss: c.iss as string,
    jti: c.jti as string,
    ...(sub !== undefined ? { sub } : {}),
    ...(sid !== undefined ? { sid } : {}),
    expiresAt: new Date(until * 1000),
  });
}
