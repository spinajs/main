import { createPublicKey } from 'node:crypto';
import type { JsonWebKey } from 'node:crypto';
import { UnexpectedServerError, errorCode } from '@spinajs/exceptions';
import { RefreshingCache, isPlainObject } from '@spinajs/util';

import { PRIVATE_JWK_MEMBERS } from '../contracts/keys.js';

/** An unknown `kid` must not let a caller make this process ask the issuer with every request. */
const REFRESH_MS = 60_000;
const MIN_RSA_BITS = 2048;
/** What `createLocalJWKSet` of `jose` throws when no key of the set fits the header. */
const NO_MATCHING_KEY = 'ERR_JWKS_NO_MATCHING_KEY';

/** A public JWK that {@link usableJwk} accepted. */
export interface IssuerJwk {
  readonly kty: string;
  readonly kid?: string;
  readonly alg?: string;
  readonly [member: string]: unknown;
}

/** A type, not an interface: only then it is assignable to the header type of `jose`, which has an index signature. */
export type IssuerKeyHeader = {
  readonly alg: string;
  readonly kid?: string;
};

export interface IssuerKeysOptions<K> {
  /** Fetches the JSON Web Key Set of the issuer: its parsed body. Throws when the issuer does not answer with one. */
  readonly load: (now: number) => Promise<unknown>;
  /** Finds the key for a header in the usable keys of a set: `createLocalJWKSet` of `jose`. */
  readonly select: (jwks: { keys: IssuerJwk[] }) => (header: IssuerKeyHeader) => Promise<K>;
  /** A set older than this is loaded again. */
  readonly maxAgeMs: number;
  /** A set older than this is not used any more, also while the issuer does not answer. Default: the last good set stays. */
  readonly serveForMs?: number;
  /** Told once for each load that failed. */
  readonly onFailure?: (err: unknown) => void;
}

/** A readable public key for signatures only: no private member, no other `use` or `key_ops`, RSA of at least 2048 bits. */
export function usableJwk(jwk: unknown): jwk is IssuerJwk {
  if (!isPlainObject(jwk) || PRIVATE_JWK_MEMBERS.some((member) => member in jwk)) {
    return false;
  }
  const { use, key_ops: ops } = jwk;
  // A key that may also sign or encrypt is shared with another use (RFC 7517 section 4.3).
  if ((use !== undefined && use !== 'sig') || (ops !== undefined && !(Array.isArray(ops) && ops.length === 1 && ops[0] === 'verify'))) {
    return false;
  }
  try {
    const key = createPublicKey({ key: jwk as JsonWebKey, format: 'jwk' });
    return key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) >= MIN_RSA_BITS;
  } catch {
    return false;
  }
}

/**
 * The signing keys one issuer publishes. Callers share one load; an unknown `kid` or a failed load asks the issuer
 * again at most once a minute.
 */
export class IssuerKeys<K> {
  private readonly sets: RefreshingCache<(header: IssuerKeyHeader) => Promise<K>>;

  constructor(private readonly options: IssuerKeysOptions<K>) {
    this.sets = new RefreshingCache({
      load: (now) => this.load(now),
      maxAgeMs: options.maxAgeMs,
      minIntervalMs: REFRESH_MS,
      coolingDownError: () => new UnexpectedServerError('the keys of the issuer could not be loaded less than a minute ago'),
    });
  }

  /** The key for a JWS header. Throws the error of `select` when none fits, and another one when there is no set to ask. */
  public async key(header: IssuerKeyHeader, now: number = Date.now()): Promise<K> {
    const select = await this.sets.get(now);
    const { serveForMs } = this.options;
    if (serveForMs !== undefined && now >= (this.sets.fetchedAt ?? 0) + serveForMs) {
      throw new UnexpectedServerError('the keys of the issuer are too old, and it gives no new ones');
    }
    try {
      return await select(header);
    } catch (err) {
      if (errorCode(err) !== NO_MATCHING_KEY) {
        throw err;
      }
      return (await this.sets.refresh(now))(header);
    }
  }

  private async load(now: number): Promise<(header: IssuerKeyHeader) => Promise<K>> {
    try {
      const body = await this.options.load(now);
      if (!isPlainObject(body) || !Array.isArray(body.keys)) {
        throw new UnexpectedServerError('the issuer answered no JSON Web Key Set');
      }
      return this.options.select({ keys: body.keys.filter(usableJwk) });
    } catch (err) {
      this.options.onFailure?.(err);
      throw err;
    }
  }
}
