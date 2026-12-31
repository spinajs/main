import { CacheConfigError } from '@spinajs/cache';
import { Config } from '@spinajs/configuration';
import { Injectable, Singleton } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';
import { RedisConnection } from '@spinajs/redis';
import type { RedisConnectionOptions } from '@spinajs/redis';
import { onceAsync } from '@spinajs/util';
import type { Redis } from 'ioredis';

/** cache.redis as the schema fills it: ioredis options, a URL, and the prefix this package puts on every key itself. */
export type RedisCacheOptions = RedisConnectionOptions & { readonly keyPrefix: string };

/** The Redis connections of every cache store and message transport of a container: their own, not shared with other Redis packages. */
@Singleton()
@Injectable()
export class RedisCacheConnection extends RedisConnection {
  @Config('cache.redis')
  protected Options: RedisCacheOptions;

  @Logger('cache')
  protected Log: Log;

  /** Put on every key by this package: ioredis would not prefix the keys a script builds. */
  public keyPrefix: string;

  /** Asked once per connection, and again after INFO failed. */
  private readonly isCluster = onceAsync(async () => {
    const cluster = /^cluster_enabled:1\b/m.test(await this.client.info('cluster'));
    if (cluster) this.Log.warn('cache-redis: cache.redis points at a Redis Cluster node, which is not supported; every cache call reads a miss');
    return cluster;
  });

  /**
   * run(), once Redis said it is not a Cluster node: there the read script would serve the entries of that node's slots
   * while their bumps fail on other nodes.
   */
  public standalone<T>(commands: (client: Redis) => Promise<T>): Promise<T> {
    return this.run(async (client) => {
      if (await this.isCluster()) throw new CacheConfigError('cache.redis points at a Redis Cluster node; @spinajs/cache-redis supports standalone Redis and Sentinel only');
      return commands(client);
    });
  }

  protected override clientOptions(): RedisConnectionOptions {
    const { keyPrefix, ...options } = this.Options;
    this.keyPrefix = keyPrefix;
    return options;
  }

  /** A warning: an outage costs a cache misses, no failed calls. */
  protected override reportOutage(error: unknown, outage = 'cache-redis: the connection failed; cache calls read misses until it is back'): void {
    this.Log.warn({ error }, outage);
  }
}
