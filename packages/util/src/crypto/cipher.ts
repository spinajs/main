import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { InvalidArgument, InvalidOption } from '@spinajs/exceptions';

import { sha256 } from './digest.js';
import { decodeB64url, encodeB64url } from './encoding.js';
import { parseKeyMaterial } from './key-material.js';

const ALGORITHM = 'aes-256-gcm';
const VERSION = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** Each key is 32 bytes as 64 hex characters, base64 or base64url. */
export interface CipherKeyOptions {
  readonly secret: string | null;
  /** Earlier keys: rows written under them still decrypt after a rotation. */
  readonly previous?: readonly string[];
}

function checkText(value: unknown, name: string): void {
  if (typeof value !== 'string' || value.length === 0) {
    throw new InvalidArgument(`${name} must be a non-empty string`, name);
  }
}

/**
 * AES-256-GCM over several keys: writes under the current key, reads with the key whose id is stored beside the text.
 * Build it with `cipherKeyRingFrom`.
 */
export class CipherKeyRing {
  /** The first 16 characters of base64url(SHA-256(key)). */
  readonly currentKeyId: string;

  // `#`, not `private`: util.inspect prints TypeScript-private fields, and these are key bytes.
  readonly #keys: ReadonlyMap<string, Buffer>;
  readonly #configPath: string;

  constructor(current: Buffer, previous: readonly Buffer[], configPath: string) {
    const entries = [current, ...previous].map((key): [string, Buffer] => [sha256(key, 'base64url').slice(0, 16), key]);
    this.currentKeyId = entries[0][0];
    this.#keys = new Map(entries);
    this.#configPath = configPath;
  }

  /**
   * `context` is authenticated, not stored: name the row and the column, and pass the same text to decrypt. Two rows
   * must never share one, so join its parts with a separator that at most one of them can contain.
   */
  encrypt(context: string, plain: string): { enc: string; keyId: string } {
    checkText(context, 'context');
    checkText(plain, 'plain');

    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.#key(this.currentKeyId), iv, { authTagLength: TAG_BYTES });
    cipher.setAAD(Buffer.from(context, 'utf8'));
    const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return { enc: [VERSION, ...[iv, cipher.getAuthTag(), ct].map(encodeB64url)].join('.'), keyId: this.currentKeyId };
  }

  /** Throws `InvalidArgument` for an unknown key id, a malformed or changed text, another key or another context. */
  decrypt(context: string, enc: string, keyId: string): string {
    checkText(context, 'context');
    const key = this.#key(keyId);

    const [version, ...parts] = typeof enc === 'string' ? enc.split('.') : [];
    const [iv, tag, ct] = parts.map(decodeB64url);
    if (version !== VERSION || parts.length !== 3 || iv?.length !== IV_BYTES || tag?.length !== TAG_BYTES || !ct?.length) {
      throw new InvalidArgument('cipher: the text is not of the form v1.<iv>.<tag>.<ct>', 'enc');
    }

    try {
      const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
      decipher.setAAD(Buffer.from(context, 'utf8'));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
    } catch (err) {
      throw new InvalidArgument('cipher: the text does not decrypt under this key and context', 'enc', undefined, err);
    }
  }

  toJSON(): { keyIds: string[] } {
    return { keyIds: [...this.#keys.keys()] };
  }

  #key(keyId: string): Buffer {
    const key = this.#keys.get(keyId);
    if (!key) {
      throw new InvalidArgument(`cipher: no configured key has the id ${JSON.stringify(String(keyId))}; add it to ${this.#configPath}.previous`, 'keyId');
    }
    return key;
  }
}

/** `configPath` is only used in error messages, which never contain a key. A missing or bad key throws `InvalidOption`. */
export function cipherKeyRingFrom(options: CipherKeyOptions | undefined, configPath: string): CipherKeyRing {
  if (!options?.secret) {
    throw new InvalidOption(`${configPath}.secret is not set`);
  }
  const previous = options.previous ?? [];
  if (!Array.isArray(previous)) {
    throw new InvalidOption(`${configPath}.previous must be a list of keys`);
  }

  const read = (text: string, at: string): Buffer => {
    const key = parseKeyMaterial(text);
    if (!key) {
      throw new InvalidOption(`${configPath}.${at} must be 32 bytes given as 64 hex characters, base64 or base64url`);
    }
    return key;
  };
  return new CipherKeyRing(
    read(options.secret, 'secret'),
    previous.map((text: string, i) => read(text, `previous[${i}]`)),
    configPath,
  );
}
