import type { IdentityRef } from './credentials.js';

/**
 * The tokens an OAuth provider issued to one identity, as `ProviderTokenStore` keeps them (plan 2, K3).
 *
 * Input rules every store holds, refusing anything else with `InvalidArgument` before it changes a row: `provider` is
 * 1 to 64 characters without `|`; `subject` is 1 to 255 characters; each token is `null` or a non-empty string; each
 * scope is an RFC 6749 section 3.3 scope-token (non-empty, no white space); a `markRevoked` reason is 1 to 64
 * characters. Lengths count Unicode code points.
 */
export interface ProviderTokenRecord {
  readonly identity: IdentityRef;
  /** The `authn.oidc.providers` key, never the strategy name: 1 to 64 characters, without `|`. */
  readonly provider: string;
  /** The external subject the tokens were issued for, 1 to 255 characters; a use checks it is still linked to `identity`. */
  readonly subject: string;
  /** `null` or a non-empty string. */
  readonly accessToken: string | null;
  readonly accessTokenExpiresAt: Date | null;
  /** `null` or a non-empty string. */
  readonly refreshToken: string | null;
  /** RFC 6749 section 3.3 scope-tokens: each non-empty, without white space. */
  readonly scopes: readonly string[];
  readonly revokedAt: Date | null;
  readonly revokedReason: string | null;
  readonly updatedAt: Date;
  /**
   * Raised by every write; `saveIf` compares it. Does not repeat for an identity and provider, also after `remove`. A
   * store that cannot keep a counter across removal (DbProviderTokenStore) starts a new row at a random value, which
   * makes a repeat improbable (about 2^-30) instead of impossible.
   */
  readonly version: number;
}

export type ProviderTokenWrite = Omit<ProviderTokenRecord, 'revokedAt' | 'revokedReason' | 'updatedAt' | 'version'>;

/**
 * One row per (identity, provider). Implementations encrypt both tokens at rest. DbProviderTokenStore in authn-orm.
 * Every method refuses input outside the rules of {@link ProviderTokenRecord} with `InvalidArgument`.
 */
export abstract class ProviderTokenStore {
  /** Inserts or replaces the row and clears a revocation. */
  abstract save(record: ProviderTokenWrite): Promise<ProviderTokenRecord>;
  /** Replaces the row only while it still has `version`; null when another writer came first or the row is gone. */
  abstract saveIf(record: ProviderTokenWrite, version: number): Promise<ProviderTokenRecord | null>;
  /**
   * A token the store cannot decrypt (its key left `previous`, or the row was changed) reads as `null`, so the record is
   * no usable grant: a use asks for consent again, and `save` and `remove` still work on the row.
   */
  abstract get(identity: IdentityRef, provider: string): Promise<ProviderTokenRecord | null>;
  /** Without `provider`: every provider of the identity. Returns how many rows went. */
  abstract remove(identity: IdentityRef, provider?: string): Promise<number>;
  /**
   * Keeps the row (so a use can say why) but drops both tokens, only while the row still has `version`; `reason` is 1 to
   * 64 characters. False when another writer came first or the row is gone: the caller read a stale row and must read
   * again.
   */
  abstract markRevoked(identity: IdentityRef, provider: string, reason: string, version: number): Promise<boolean>;
  /** Drops the access token and its expiry, only while the row still has `version`; the refresh token stays. False as for `markRevoked`. */
  abstract dropAccessToken(identity: IdentityRef, provider: string, version: number): Promise<boolean>;
}

export const PROVIDER_TOKEN_EVENT_TYPES = Object.freeze(['provider-token.store', 'provider-token.use', 'provider-token.refresh', 'provider-token.revoke', 'provider-token.remove', 'provider-token.consent', 'provider-token.obo'] as const);
