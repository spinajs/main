import { createHash, createPublicKey } from 'node:crypto';
import type { Ed25519PublicJwk, KeyAlgorithm, KeyMaterial, P256PublicJwk, PublicJwk } from '@spinajs/authn/contracts';
import { isPlainObject } from '@spinajs/util';
import { decodeB64url } from '@spinajs/util/crypto';
import { isCanonicalPoint, isSmallOrder } from './ed25519.js';

export const KEY_ALGORITHMS: readonly KeyAlgorithm[] = Object.freeze(['EdDSA', 'ES256']);

const KID = /^[A-Za-z0-9._-]{1,64}$/;

export function isValidKid(kid: unknown): kid is string {
  return typeof kid === 'string' && KID.test(kid);
}

const has32Bytes = (v: unknown): v is string => decodeB64url(v)?.length === 32;

function importable(jwk: PublicJwk): boolean {
  try {
    createPublicKey({ key: { ...jwk }, format: 'jwk' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Design §22.10, canvas C8 D5: an Ed25519 key (RFC 8037) whose `x` is a canonical point and not of small order, or a
 * P-256 key whose `x` and `y` are 32 bytes and on the curve; never a private part. Members other than the required ones
 * are dropped, never trusted (the algorithm comes from the key type). Null for anything else.
 */
export function checkPublicJwk(input: unknown, allowed: readonly KeyAlgorithm[] = KEY_ALGORITHMS): KeyMaterial | null {
  if (!isPlainObject(input) || 'd' in input) {
    return null;
  }
  let material: KeyMaterial | null = null;
  if (input.kty === 'OKP' && input.crv === 'Ed25519' && has32Bytes(input.x)) {
    const x = decodeB64url(input.x)!;
    if (isCanonicalPoint(x) && !isSmallOrder(x)) {
      const jwk: Ed25519PublicJwk = { kty: 'OKP', crv: 'Ed25519', x: input.x };
      material = { alg: 'EdDSA', jwk };
    }
  } else if (input.kty === 'EC' && input.crv === 'P-256' && has32Bytes(input.x) && has32Bytes(input.y)) {
    const jwk: P256PublicJwk = { kty: 'EC', crv: 'P-256', x: input.x, y: input.y };
    material = { alg: 'ES256', jwk };
  }
  if (!material || !allowed.includes(material.alg) || !importable(material.jwk)) {
    return null;
  }
  return material;
}

/** RFC 7638: the required members only, in lexicographic order, no whitespace; SHA-256, base64url. */
export function thumbprint(jwk: PublicJwk): string {
  const json = jwk.kty === 'OKP' ? JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x }) : JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
  return createHash('sha256').update(json, 'utf8').digest('base64url');
}
