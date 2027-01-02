import { decodeB64url, encodeB64url, sha256 } from '@spinajs/util/crypto';
import type { IdentityRef } from '@spinajs/authn/contracts';

/** Bound to the address, so a link mailed for one pending address never confirms a later one. Fits DbSecretStore's 32 characters. */
export const emailChangePurpose = (address: string): string => `email-change:${sha256(address).slice(0, 16)}`;

/**
 * POST /auth/verify takes the secret alone, and a SecretStore redeems per identity, so the mailed secret carries its
 * identity: `base64url(JSON [type, id]).raw`. The identity part is no secret; the raw part is.
 */
export function verifySecretOf(id: IdentityRef, raw: string): string {
  return `${encodeB64url(JSON.stringify([id.type, id.id]))}.${raw}`;
}

export function parseVerifySecret(secret: string): { id: IdentityRef; raw: string } | null {
  const parts = typeof secret === 'string' ? secret.split('.') : [];
  const json = decodeB64url(parts[0])?.toString('utf8');
  if (parts.length !== 2 || !json || parts[1] === '') {
    return null;
  }
  try {
    const ref: unknown = JSON.parse(json);
    if (Array.isArray(ref) && ref.length === 2 && ref.every((v) => typeof v === 'string' && v !== '')) {
      return { id: { type: ref[0] as string, id: ref[1] as string }, raw: parts[1] };
    }
    return null;
  } catch {
    return null;
  }
}
