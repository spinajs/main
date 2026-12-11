import { CacheConfigError } from '@spinajs/cache';
import { Config } from '@spinajs/configuration';
import { AsyncService, Injectable, Singleton } from '@spinajs/di';
import { Redis } from 'ioredis';
import type { RedisOptions } from 'ioredis';
import { warnCache } from './log.js';

/** cache.redis: ioredis options, a URL, and the prefix this package puts on every key itself. */
export type RedisCacheOptions = RedisOptions & { readonly url?: string; readonly keyPrefix?: string };

const DEFAULT_PREFIX = 'cache:';
// A cache call waits at most this long for a Redis that is away, also while ioredis reconnects, then reads a miss.
const CLIENT_DEFAULTS: RedisOptions = { commandTimeout: 500, maxRetriesPerRequest: 1 };
const QUIT_TIMEOUT_MS = 1000;

async function close(client: Redis): Promise<void> {
  if (client.status !== 'ready') {
    client.disconnect();
    return;
  }
  let timer: NodeJS.Timeout | undefined;
  const quit = client.quit().then(
    () => true,
    () => false,
  );
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), QUIT_TIMEOUT_MS);
  });
  const quitted = await Promise.race([quit, late]);
  clearTimeout(timer);
  if (!quitted) client.disconnect();
}

/** The Redis connections of every cache store and bus of a container: their own, not shared with other Redis packages. */
@Singleton()
@Injectable()
export class RedisCacheConnection extends AsyncService {
  @Config('cache.redis')
  protected Options: RedisCacheOptions | undefined;

  public client: Redis;

  /** Put on every key by this package: ioredis would not prefix the keys a script builds. */
  public keyPrefix: string;

  private checking: Promise<Redis> | undefined;

  private readonly subscribers: Redis[] = [];

  public async resolve(): Promise<void> {
    const { url, keyPrefix, ...options }: RedisCacheOptions = this.Options ?? {};
    this.keyPrefix = keyPrefix ?? DEFAULT_PREFIX;
    this.client = this.watch(this.createClient(url, { ...CLIENT_DEFAULTS, ...options }));
    await super.resolve();
  }

  public async dispose(): Promise<void> {
    await Promise.all([this.client, ...this.subscribers].map(close));
    await super.dispose();
  }

  /** A connection of its own for SUBSCRIBE, closed with this one; it does not resubscribe by itself, RedisTagBus does. */
  public createSubscriber(): Redis {
    // lazyConnect would leave a subscriber that sends no command unconnected, and the bus would never subscribe.
    const subscriber = this.watch(this.client.duplicate({ autoResubscribe: false, lazyConnect: false }), 'cache-redis: the tag bus connection failed; this process hears no invalidation of another until it is back');
    this.subscribers.push(subscriber);
    return subscriber;
  }

  /**
   * The client, once Redis said it is not a Cluster node (asked once per connection): on a cluster node the read
   * script would serve the entries of that node's slots while their bumps fail on other nodes.
   */
  public standalone(): Promise<Redis> {
    this.checking ??= this.check();
    return this.checking;
  }

  protected createClient(url: string | undefined, options: RedisOptions): Redis {
    return url === undefined ? new Redis(options) : new Redis(url, options);
  }

  /** One log line per outage: ioredis reports every failed reconnect attempt as an error. */
  protected watch(client: Redis, outage = 'cache-redis: the connection failed; cache calls read misses until it is back'): Redis {
    let down = false;
    client.on('error', (error: unknown) => {
      if (down) return;
      down = true;
      warnCache({ error }, outage);
    });
    client.on('ready', () => {
      down = false;
    });
    return client;
  }

  private async check(): Promise<Redis> {
    let info: string;
    try {
      info = await this.client.info('cluster');
    } catch (error) {
      // Not known yet: the next call asks again.
      this.checking = undefined;
      throw error;
    }
    if (!/^cluster_enabled:1\b/m.test(info)) return this.client;
    warnCache({}, 'cache-redis: cache.redis points at a Redis Cluster node, which is not supported; every cache call reads a miss');
    throw new CacheConfigError('cache.redis points at a Redis Cluster node; @spinajs/cache-redis supports standalone Redis and Sentinel only');
  }
}
