import { createHash } from 'node:crypto';
import { isFiniteNumber } from '@spinajs/util';
import { timingSafeEqualStr } from '@spinajs/util/crypto';

import { refuseToken } from '../jwks.js';
import type { OidcJwks, OidcTokenRules } from '../jwks.js';
import { isClaimText } from '../support.js';

export interface IdTokenRules extends OidcTokenRules {
  readonly nonce: string;
  readonly accessToken: string;
  /** A re-authentication's flow start, unix seconds: auth_time must be given and no earlier, within the clock skew. */
  readonly authenticatedSince?: number;
}

export type IdTokenClaims = Readonly<Record<string, unknown>>;

/** OIDC Core §3.1.3.6: the hash of the alg's JWS hash function (Ed25519 signs with SHA-512). */
function atHashAlgorithm(alg: string): string {
  if (alg.endsWith('256')) return 'sha256';
  if (alg.endsWith('384')) return 'sha384';
  return 'sha512';
}

export function atHashOf(accessToken: string, alg: string): string {
  const digest = createHash(atHashAlgorithm(alg)).update(accessToken, 'ascii').digest();
  return digest.subarray(0, digest.length / 2).toString('base64url');
}

/**
 * OIDC Core §3.1.3.7: what {@link OidcJwks.verify} checks, then azp, exp, nonce, sub, at_hash and, for a re-authentication,
 * auth_time. Throws on any failure; the message names the check, never a token.
 */
export async function validateIdToken(token: string, jwks: OidcJwks, r: IdTokenRules): Promise<IdTokenClaims> {
  const { header, claims: c } = await jwks.verify(token, r);
  if (c.azp !== undefined && c.azp !== r.clientId) refuseToken('azp');
  if (Array.isArray(c.aud) && c.aud.length > 1 && c.azp === undefined) refuseToken('azp');
  if (!isFiniteNumber(c.exp)) refuseToken('exp');

  if (typeof c.nonce !== 'string' || !timingSafeEqualStr(c.nonce, r.nonce)) refuseToken('nonce');
  if (!isClaimText(c.sub)) refuseToken('sub');
  if (c.at_hash !== undefined && (typeof c.at_hash !== 'string' || !timingSafeEqualStr(c.at_hash, atHashOf(r.accessToken, header.alg)))) refuseToken('at_hash');
  const now = r.now.getTime() / 1000;
  const skew = r.clockSkewSeconds;
  if (r.authenticatedSince !== undefined && (!isFiniteNumber(c.auth_time) || c.auth_time + skew < r.authenticatedSince || c.auth_time > now + skew)) refuseToken('auth_time');

  return Object.freeze({ ...c });
}
