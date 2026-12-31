import { randomUUID } from 'node:crypto';
import { CacheStore } from '@spinajs/cache';
import type { CacheEntry, CacheSettings, CacheStoreRead, TagBump } from '@spinajs/cache';
import { Autoinject, Injectable, NewInstance } from '@spinajs/di';
import { RedisCacheConnection } from './connection.js';
import { decodeEntry, encodeEntry } from './entry.js';
import { entryKey, versionKey, versionKeyPrefix } from './keys.js';
import { BUMP_TAGS, READ_ENTRY, READ_VERSIONS, runScript } from './scripts.js';

/**
 * Entries and tag versions in Redis, shared by every process on the same keyPrefix. A read checks the versions in its
 * own round trip; a version is a token of a random nonce and the Redis time, so no tag gets one back, and a version
 * Redis lost is a miss. Redis errors, and a Cluster node, reach the cache, which reads them as misses.
 */
@NewInstance()
@Injectable(CacheStore)
export class RedisCacheStore extends CacheStore {
  @Autoinject(RedisCacheConnection)
  protected Connection: RedisCacheConnection;

  /** The cap of every TTL. */
  private maxTtlMs: number;

  public async configure({ maxTtlMs }: Pick<CacheSettings, 'maxTtlMs'>): Promise<void> {
    this.maxTtlMs = Math.max(1, Math.ceil(maxTtlMs));
  }

  public async get(key: string): Promise<CacheStoreRead | undefined> {
    const prefix = this.Connection.keyPrefix;
    const answer = await this.Connection.standalone((client) => runScript(client, READ_ENTRY, [entryKey(prefix, key)], [versionKeyPrefix(prefix)]));
    if (typeof answer !== 'string') return undefined;
    const entry = decodeEntry(answer.slice(1));
    if (entry === undefined) {
      await this.delete(key);
      return undefined;
    }
    return { entry, valid: answer.startsWith('1') };
  }

  public async set(key: string, entry: CacheEntry): Promise<void> {
    const ttlMs = Math.max(1, Math.ceil(Math.min(entry.ttlMs + entry.swrMs, this.maxTtlMs)));
    await this.Connection.standalone((client) => client.set(entryKey(this.Connection.keyPrefix, key), encodeEntry(entry), 'PX', ttlMs));
  }

  public async delete(key: string): Promise<void> {
    await this.Connection.standalone((client) => client.del(entryKey(this.Connection.keyPrefix, key)));
  }

  public async versions(tags: readonly string[]): Promise<readonly string[]> {
    if (tags.length === 0) return [];
    const keys = tags.map((tag) => versionKey(this.Connection.keyPrefix, tag));
    const answer = await this.Connection.standalone((client) => runScript(client, READ_VERSIONS, keys, [String(this.maxTtlMs), randomUUID()]));
    const versions = typeof answer === 'string' ? answer.split('\n') : [];
    // A wrong count would pair a tag with another tag's version; failing makes the cache compute without storing.
    if (versions.length !== tags.length) throw new Error(`cache-redis: Redis answered ${versions.length} versions for ${tags.length} tags`);
    return versions;
  }

  /** A replay of refused bumps can bring many tags at once; they travel as KEYS, never unpacked. */
  public async bump(bumps: readonly TagBump[]): Promise<void> {
    if (bumps.length === 0) return;
    const keys = bumps.map(({ tag }) => versionKey(this.Connection.keyPrefix, tag));
    await this.Connection.standalone((client) => runScript(client, BUMP_TAGS, keys, [String(this.maxTtlMs), randomUUID()]));
  }
}
