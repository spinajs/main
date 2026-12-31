import { sign } from 'node:crypto';
import { hmacSha256, encodeB64url } from '@spinajs/util/crypto';
import type { KitKeyPair } from '../harness/index.js';

/** Key 'none' gives an empty signature; { hmacKey } signs HS256. ES256 signatures are 64-byte ieee-p1363. */
export function signCompactJws(header: Record<string, unknown>, payload: Record<string, unknown> | string, key: KitKeyPair | 'none' | { hmacKey: Uint8Array }): string {
  const input = `${encodeB64url(JSON.stringify(header))}.${encodeB64url(typeof payload === 'string' ? payload : JSON.stringify(payload))}`;
  let signature: Buffer;
  if (key === 'none') {
    signature = Buffer.alloc(0);
  } else if ('hmacKey' in key) {
    signature = hmacSha256(key.hmacKey, input, 'buffer');
  } else if (key.alg === 'EdDSA') {
    signature = sign(null, Buffer.from(input), key.privateKey);
  } else {
    signature = sign('sha256', Buffer.from(input), { key: key.privateKey, dsaEncoding: 'ieee-p1363' });
  }
  return `${input}.${encodeB64url(signature)}`;
}

export function compactJws(parts: readonly [string, string, string]): string {
  return parts.join('.');
}
