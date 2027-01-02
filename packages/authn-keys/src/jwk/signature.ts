import { sign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import type { KeyAlgorithm } from '@spinajs/authn/contracts';

/** Raw signature length for both algorithms: Ed25519, and ES256 as IEEE P1363 r || s. */
export const SIGNATURE_BYTES = 64;

/** Raw signature: Ed25519, or ES256 over SHA-256 as IEEE P1363. */
export function signRaw(alg: KeyAlgorithm, privateKey: KeyObject, data: Uint8Array): Buffer {
  return alg === 'EdDSA' ? sign(null, data, privateKey) : sign('sha256', data, { key: privateKey, dsaEncoding: 'ieee-p1363' });
}
