import { ALL_CREDENTIALS_TAG, AUTHN_TAG_PREFIX, credentialTag, identityTag } from '@spinajs/authn/contracts';
import type { IdentityRef, KeyRecord } from '@spinajs/authn/contracts';
import type { MessageBus } from '@spinajs/message-bus';
import { LruTtlCache } from '@spinajs/util';

import { KeyStore } from './store.js';

/** `authn.keys.cache`: how long `KeyRegistry.byId` serves a key from memory. */
export interface KeyCacheOptions {
  /** 0 turns the cache off. */
  readonly ttlSeconds: number;
  readonly maxEntries: number;
}

/**
 * A KeyStore whose `get` is served from memory for `ttlSeconds`. Every write through it and every credential tag on the
 * message bus evicts; a key revoked in a process the bus does not reach is seen within the ttl. Unknown kids are never cached.
 */
export class CachedKeyStore extends KeyStore {
  private readonly keys: LruTtlCache<string, KeyRecord> | null;
  /** Bumped by every eviction: a read that started before it must not store what it read. */
  private epoch = 0;
  private readonly unsubscribe: (() => void) | undefined;

  constructor(
    protected readonly inner: KeyStore,
    protected readonly options: KeyCacheOptions,
    protected readonly bus?: MessageBus,
  ) {
    super();
    this.keys = options.ttlSeconds > 0 ? new LruTtlCache<string, KeyRecord>({ maxEntries: options.maxEntries, ttlMs: options.ttlSeconds * 1000, expireOnClockRewind: true }) : null;
    this.unsubscribe =
      this.keys && bus
        ? bus.subscribe(
            ({ tags }) => this.evict(tags),
            () => this.evict([ALL_CREDENTIALS_TAG]),
          )
        : undefined;
  }

  public async insert(key: KeyRecord): Promise<'inserted' | 'duplicate'> {
    try {
      return await this.inner.insert(key);
    } finally {
      this.evict([credentialTag('key', key.kid)]);
    }
  }

  public async get(kid: string): Promise<KeyRecord | null> {
    const cached = this.keys?.get(kid);
    if (cached !== undefined) {
      return cached;
    }
    const since = this.epoch;
    const key = await this.inner.get(kid);
    if (key !== null && this.keys !== null && since === this.epoch) {
      this.keys.set(kid, key, { tags: [credentialTag('key', kid), identityTag(key.owner), ALL_CREDENTIALS_TAG] });
    }
    return key;
  }

  public listByOwner(owner: IdentityRef): Promise<readonly KeyRecord[]> {
    return this.inner.listByOwner(owner);
  }

  public async revoke(owner: IdentityRef, kid: string, at: Date): Promise<'revoked' | 'already' | 'none'> {
    const tags = [credentialTag('key', kid)];
    try {
      const done = await this.inner.revoke(owner, kid, at);
      // In a caller's transaction a read before the commit stores the old row again.
      await this.inner.afterCommit(() => this.evict(tags));
      return done;
    } finally {
      this.evict(tags);
    }
  }

  public afterCommit(cb: () => void | Promise<void>): Promise<void> {
    return this.inner.afterCommit(cb);
  }

  public async touch(kid: string, at: Date): Promise<void> {
    try {
      await this.inner.touch(kid, at);
    } finally {
      this.evict([credentialTag('key', kid)]);
    }
  }

  /** Stops listening to the bus. */
  public dispose(): Promise<void> {
    this.unsubscribe?.();
    this.keys?.clear();
    return Promise.resolve();
  }

  private evict(tags: readonly string[]): void {
    // The bus carries the tags of every package; one of another must not keep a read in flight from being stored.
    if (tags.some((tag) => tag.startsWith(AUTHN_TAG_PREFIX))) {
      this.epoch++;
      this.keys?.invalidate(tags);
    }
  }
}
