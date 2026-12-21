import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

import type { IdentityRef } from '@spinajs/authn/contracts';
// CipherKeyRing defaults to authn.mfa.encryptionKey, a key of this schema.
import '@spinajs/authn/register-schema';
import { InvalidArgument, InvalidOption } from '@spinajs/exceptions';
import { _check_arg, _is_string, _non_empty, _reg_match } from '@spinajs/util';

import { identityKey } from '../identity.js';

const ALGORITHM = 'aes-256-gcm';
const VERSION = 'v1';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** The MFA encryption key (`authn.mfa.encryptionKey.secret`) and its id, which `authn_mfa.key_id` stores. */
export interface MfaKey {
  /** Not enumerable, so it stays out of logs and JSON. */
  readonly key: Buffer;
  /** The first 16 characters of base64url(SHA-256(key)). */
  readonly keyId: string;
}

const HEX = /^[0-9a-fA-F]{64}$/;
const BASE64 = /^[A-Za-z0-9+/]{43}=?$/;
const BASE64URL = /^[A-Za-z0-9_-]{43}$/;

/**
 * Reads a 32-byte key given as 64 hex characters, base64 (44, or 43 unpadded) or base64url (43). Anything else
 * throws `InvalidOption`; the message never contains the value.
 */
export function mfaKeyFrom(secret: string): MfaKey {
  let key: Buffer | undefined;
  if (typeof secret === 'string') {
    if (HEX.test(secret)) {
      key = Buffer.from(secret, 'hex');
    } else if (BASE64.test(secret) || BASE64URL.test(secret)) {
      key = Buffer.from(secret, 'base64');
      // Unused low bits in the last character would let several texts name one key.
      if (key.toString('base64url') !== secret.replace(/=$/, '').replace(/\+/g, '-').replace(/\//g, '_')) key = undefined;
    }
  }
  if (!key || key.length !== KEY_BYTES) {
    throw new InvalidOption('authn.mfa.encryptionKey.secret must be 32 bytes given as 64 hex characters, base64 or base64url');
  }

  const result = { keyId: createHash('sha256').update(key).digest('base64url').slice(0, 16) } as { key: Buffer; keyId: string };
  Object.defineProperty(result, 'key', { value: key, enumerable: false });
  return Object.freeze(result);
}

function aad(identity: IdentityRef | string, step: string): Buffer {
  const id = typeof identity === 'string' ? identity : identityKey(identity);
  _check_arg(_is_string(_non_empty()))(id, 'identity');
  // With no "|" in the step, the last "|" splits the AAD into exactly one (identity, step) pair.
  _check_arg(_is_string(_non_empty(), _reg_match(/^[^|]*$/)))(step, 'step');
  return Buffer.from(`${id}|${step}`, 'utf8');
}

/** AES-256-GCM under `key` with AAD `${identity}|${step}`; returns `v1.<iv>.<tag>.<ct>`, each part base64url. */
export function encryptMfaSecret(key: MfaKey, identity: IdentityRef | string, step: string, plain: string): string {
  _check_arg(_is_string(_non_empty()))(plain, 'plain');
  const ad = aad(identity, step);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key.key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(ad);
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [VERSION, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.');
}

const PART = /^[A-Za-z0-9_-]+$/;

/** Throws `InvalidArgument` on a malformed text, another key, a changed text or another row's identity or step. */
export function decryptMfaSecret(key: MfaKey, identity: IdentityRef | string, step: string, enc: string): string {
  const ad = aad(identity, step);
  const parts = typeof enc === 'string' ? enc.split('.') : [];
  if (parts.length !== 4 || parts[0] !== VERSION || !parts.slice(1).every((p) => PART.test(p))) {
    throw new InvalidArgument('MFA cipher: the cipher text is not of the form v1.<iv>.<tag>.<ct>');
  }
  const [iv, tag, ct] = parts.slice(1).map((p) => Buffer.from(p, 'base64url'));
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new InvalidArgument('MFA cipher: the cipher text has a wrong IV or tag length');
  }

  try {
    const decipher = createDecipheriv(ALGORITHM, key.key, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(ad);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
  } catch (err) {
    throw new InvalidArgument('MFA cipher: the cipher text does not decrypt under this key for this identity and step', undefined, undefined, err);
  }
}

export interface CipherKeyOptions {
  readonly secret: string | null;
  readonly previous?: readonly string[];
}

/** The AES-256-GCM cipher of this package over several keys: writes under the current key, reads with the key whose id the row stores. */
export class CipherKeyRing {
  private readonly byId = new Map<string, MfaKey>();

  constructor(
    readonly current: MfaKey,
    previous: readonly MfaKey[] = [],
    private readonly configPath = 'authn.mfa.encryptionKey',
  ) {
    for (const key of [current, ...previous]) {
      if (!this.byId.has(key.keyId)) this.byId.set(key.keyId, key);
    }
  }

  encrypt(identity: IdentityRef | string, purpose: string, plain: string): { enc: string; keyId: string } {
    return { enc: encryptMfaSecret(this.current, identity, purpose, plain), keyId: this.current.keyId };
  }

  decrypt(identity: IdentityRef | string, purpose: string, enc: string, keyId: string): string {
    const key = this.byId.get(keyId);
    if (!key) throw new InvalidArgument(`cipher: no configured key has the id ${JSON.stringify(String(keyId))}; add it to ${this.configPath}.previous`);
    return decryptMfaSecret(key, identity, purpose, enc);
  }

  toJSON(): { keyIds: string[] } {
    return { keyIds: [...this.byId.keys()] };
  }
}

export function keyRingFrom(options: CipherKeyOptions | undefined, configPath: string): CipherKeyRing {
  if (typeof options?.secret !== 'string' || options.secret.length === 0) throw new InvalidOption(`${configPath}.secret is not set`);
  if (options.previous !== undefined && !Array.isArray(options.previous)) throw new InvalidOption(`${configPath}.previous must be a list of keys`);
  const read = (value: string, at: string): MfaKey => {
    try {
      return mfaKeyFrom(value);
    } catch {
      // mfaKeyFrom names authn.mfa.encryptionKey.secret whatever key it read.
      throw new InvalidOption(`${configPath}.${at} must be 32 bytes given as 64 hex characters, base64 or base64url`);
    }
  };
  return new CipherKeyRing(read(options.secret, 'secret'), (options.previous ?? []).map((p, i) => read(p, `previous[${i}]`)), configPath);
}
