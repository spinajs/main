import { ALL_CREDENTIALS_TAG, AUTHN_TAG_PREFIX, credentialTag, identityTag } from '@spinajs/authn/contracts';
import type { TokenRecord, TokenValidation } from '@spinajs/authn/contracts';
import type { MessageBus } from '@spinajs/message-bus';
import { LruTtlCache } from '@spinajs/util';

/** `authn.token.cache`. */
export interface TokenCacheConfig {
  /** 0 turns the cache off. */
  readonly ttlSeconds: number;
  readonly maxEntries: number;
}

export type ValidatedToken = Extract<TokenValidation, { ok: true }>;

interface Entry {
  readonly validation: ValidatedToken;
  /** The token's own expiry. */
  readonly expiresAt: number;
  /** When the rows behind it were read; a stamp keeps it, so it never outlives the ttl. */
  readonly readAt: number;
}

/**
 * Successful validations by token hash (never the plaintext), for `ttlSeconds`. Revocations and identity changes
 * evict by tag through {@link evict}, also when they arrive on the message bus.
 */
export class TokenValidationCache {
  private readonly entries: LruTtlCache<string, Entry> | null;
  private readonly ttlMs: number;
  /** Token id to hash, for {@link stamp}; kept in step by `onEvict`. */
  private readonly hashes = new Map<string, string>();
  /** Bumped by every eviction: a validation that read the rows before it must not store what it read. */
  private epoch = 0;
  private readonly unsubscribe: (() => void) | undefined;

  constructor(config: TokenCacheConfig, bus?: MessageBus) {
    this.ttlMs = config.ttlSeconds * 1000;
    this.entries =
      this.ttlMs > 0
        ? new LruTtlCache<string, Entry>({
            maxEntries: config.maxEntries,
            ttlMs: this.ttlMs,
            expireOnClockRewind: true,
            onEvict: (hash, entry) => {
              if (this.hashes.get(entry.validation.token.id) === hash) {
                this.hashes.delete(entry.validation.token.id);
              }
            },
          })
        : null;
    this.unsubscribe =
      this.entries && bus
        ? bus.subscribe(
            ({ tags }) => this.evict(tags),
            () => this.evict([ALL_CREDENTIALS_TAG]),
          )
        : undefined;
  }

  /** Taken before the rows are read, and handed to {@link set}. */
  public mark(): number {
    return this.epoch;
  }

  /** The cached validation, unless the token expired by `now`. */
  public get(hash: string, now: number): ValidatedToken | undefined {
    const entry = this.entries?.get(hash);
    if (entry === undefined) {
      return undefined;
    }
    if (entry.expiresAt <= now) {
      this.entries!.delete(hash);
      return undefined;
    }
    return entry.validation;
  }

  /** Stores `validation` unless an eviction ran since `since` was marked. */
  public set(hash: string, validation: ValidatedToken, expiresAt: number, since: number): void {
    if (this.entries === null || since !== this.epoch) {
      return;
    }
    this.put(hash, { validation, expiresAt, readAt: Date.now() }, this.ttlMs);
  }

  /** The last use `touch` wrote, so the cached record does not ask for another stamp on every request. */
  public stamp(id: string, at: Date, ip: string | null): void {
    const hash = this.hashes.get(id);
    const entry = hash === undefined ? undefined : this.entries?.peek(hash);
    if (hash === undefined || entry === undefined) {
      return;
    }
    const remaining = entry.readAt + this.ttlMs - Date.now();
    if (remaining <= 0) {
      return;
    }
    const { lastUsedIp: _previous, ...rest } = entry.validation.token;
    const token: TokenRecord = { ...rest, lastUsedAt: at, ...(ip !== null ? { lastUsedIp: ip } : {}) };
    this.put(hash, { ...entry, validation: { ...entry.validation, token } }, remaining);
  }

  public evict(tags: readonly string[]): void {
    // The bus carries the tags of every package; one of another must not keep a validation in flight from being stored.
    if (tags.some((tag) => tag.startsWith(AUTHN_TAG_PREFIX))) {
      this.epoch++;
      this.entries?.invalidate(tags);
    }
  }

  public dispose(): void {
    this.unsubscribe?.();
    this.entries?.clear();
  }

  private put(hash: string, entry: Entry, ttlMs: number): void {
    const { token, identity } = entry.validation;
    // An agent token is tagged with its owner (token.owner) and with itself as an identity.
    const tags = [credentialTag('token', token.id), identityTag(token.owner), identityTag(identity), ALL_CREDENTIALS_TAG];
    this.entries!.set(hash, entry, { ttlMs, tags });
    this.hashes.set(token.id, hash);
  }
}
