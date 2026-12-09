import { randomUUID } from 'node:crypto';
import { CacheStore } from '@spinajs/cache';
import type { CacheEntry, CacheSettings, CacheStoreRead, TagBump } from '@spinajs/cache';
import { Injectable, NewInstance } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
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
  private connection: RedisCacheConnection;
  private maxTtlMs = 3_600_000;

  public async configure(settings: CacheSettings, container: IContainer): Promise<void> {
    this.useConnection(await container.resolve(RedisCacheConnection), settings.maxTtlMs);
  }

  /** The connection and the cap of every TTL; configure() calls it, a second store of one process in a test too. */
  public useConnection(connection: RedisCacheConnection, maxTtlMs: number): this {
    this.connection = connection;
    this.maxTtlMs = Math.max(1, Math.ceil(maxTtlMs));
    return this;
  }

  public async get(key: string): Promise<CacheStoreRead | undefined> {
    const client = await this.connection.standalone();
    const prefix = this.connection.keyPrefix;
    const answer = await runScript(client, READ_ENTRY, [entryKey(prefix, key)], [versionKeyPrefix(prefix)]);
    if (typeof answer !== 'string') return undefined;
    const entry = decodeEntry(answer.slice(1));
    if (entry === undefined) {
      await this.delete(key);
      return undefined;
    }
    return { entry, valid: answer.startsWith('1') };
  }

  public async set(key: string, entry: CacheEntry): Promise<void> {
    const client = await this.connection.standalone();
    const ttlMs = Math.max(1, Math.ceil(Math.min(entry.ttlMs + entry.swrMs, this.maxTtlMs)));
    await client.set(entryKey(this.connection.keyPrefix, key), encodeEntry(entry), 'PX', ttlMs);
  }

  public async delete(key: string): Promise<void> {
    const client = await this.connection.standalone();
    await client.del(entryKey(this.connection.keyPrefix, key));
  }

  public async versions(tags: readonly string[]): Promise<readonly string[]> {
    if (tags.length === 0) return [];
    const client = await this.connection.standalone();
    const keys = tags.map((tag) => versionKey(this.connection.keyPrefix, tag));
    const answer = await runScript(client, READ_VERSIONS, keys, [String(this.maxTtlMs), randomUUID()]);
    const versions = typeof answer === 'string' ? answer.split('\n') : [];
    // A wrong count would pair a tag with another tag's version; failing makes the cache compute without storing.
    if (versions.length !== tags.length) throw new Error(`cache-redis: Redis answered ${versions.length} versions for ${tags.length} tags`);
    return versions;
  }

  /** A replay of refused bumps can bring many tags at once; they travel as KEYS, never unpacked. */
  public async bump(bumps: readonly TagBump[]): Promise<void> {
    if (bumps.length === 0) return;
    const client = await this.connection.standalone();
    const keys = bumps.map(({ tag }) => versionKey(this.connection.keyPrefix, tag));
    await runScript(client, BUMP_TAGS, keys, [String(this.maxTtlMs), randomUUID()]);
  }
}
