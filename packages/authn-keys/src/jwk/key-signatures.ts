import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { Injectable, SyncService } from '@spinajs/di';
import type { KeyAlgorithm, KeyMaterial } from '@spinajs/authn/contracts';
import { BoundedMap, isPlainObject } from '@spinajs/util';
import { isSmallOrder } from './ed25519.js';
import { checkPublicJwk } from './keys.js';
import { SIGNATURE_BYTES } from './signature.js';

const MAX_CHECKED_KEYS = 1024;

/** Checks raw signatures of public keys, always with the key's own algorithm. */
@Injectable()
export class KeySignatures extends SyncService {
  private readonly checked = new BoundedMap<string, KeyObject>(MAX_CHECKED_KEYS);

  private standIns: Readonly<Record<KeyAlgorithm, KeyObject>>;

  public resolve(): void {
    this.standIns = { EdDSA: generateKeyPairSync('ed25519').publicKey, ES256: generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey };
    super.resolve();
  }

  /** Null for a key that fails the checks of `checkPublicJwk`; false for a wrong signature, or one that is not 64 bytes. */
  public verify(material: KeyMaterial, data: Uint8Array, signature: Uint8Array): boolean | null {
    const key = this.keyOf(material);
    return key && this.holds(material.alg, key, data, signature);
  }

  /** The work of one verification under a key nobody holds, so an unknown key costs what a known one does. */
  public verifyNothing(alg: KeyAlgorithm, data: Uint8Array, signature: Uint8Array): void {
    this.holds(alg, this.standIns[alg], data, signature.length === SIGNATURE_BYTES ? signature : Buffer.alloc(SIGNATURE_BYTES, 1));
  }

  /** Materials can come from a caller's key lookup, so they are checked here again; kept, as the point check costs a few modular powers. */
  private keyOf(material: KeyMaterial): KeyObject | null {
    const id = isPlainObject(material) && isPlainObject(material.jwk) ? this.idOf(material) : null;
    if (id === null) {
      return null;
    }
    const held = this.checked.get(id);
    if (held) {
      return held;
    }
    const ok = checkPublicJwk(material.jwk);
    if (ok?.alg !== material.alg) {
      return null;
    }
    const key = createPublicKey({ key: { ...ok.jwk }, format: 'jwk' });
    this.checked.set(id, key);
    return key;
  }

  private idOf(m: KeyMaterial): string | null {
    const jwk = m.jwk as unknown as Record<string, unknown>;
    if ('d' in jwk || typeof jwk.x !== 'string') {
      return null;
    }
    if (m.alg === 'EdDSA' && jwk.kty === 'OKP' && jwk.crv === 'Ed25519') {
      return `EdDSA:${jwk.x}`;
    }
    if (m.alg === 'ES256' && jwk.kty === 'EC' && jwk.crv === 'P-256' && typeof jwk.y === 'string') {
      return `ES256:${jwk.x}:${jwk.y}`;
    }
    return null;
  }

  private holds(alg: KeyAlgorithm, key: KeyObject, data: Uint8Array, signature: Uint8Array): boolean {
    if (signature.length !== SIGNATURE_BYTES) {
      return false;
    }
    try {
      if (alg === 'EdDSA') {
        // ed25519-dalek's verify_strict refuses a small-order R and not every OpenSSL does; both sides must agree.
        return !isSmallOrder(signature.subarray(0, 32)) && verify(null, data, key, signature);
      }
      return verify('sha256', data, { key, dsaEncoding: 'ieee-p1363' }, signature);
    } catch {
      return false;
    }
  }
}
