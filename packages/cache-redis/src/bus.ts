import { TagBus } from '@spinajs/cache';
import type { TagBump } from '@spinajs/cache';
import { Autoinject, Container, Injectable, Singleton } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { ReplyError } from 'ioredis';
import type { Redis } from 'ioredis';
import { RedisCacheConnection } from './connection.js';
import { bumpChannel } from './keys.js';
import { warnCache } from './log.js';

type Delivery = (bumps: readonly TagBump[]) => void;

export function encodeBumps(bumps: readonly TagBump[]): string {
  return JSON.stringify(bumps.map(({ tag, version }) => [tag, version]));
}

/** undefined for a message that is not a list of [tag, version] pairs. */
export function decodeBumps(message: string): TagBump[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(message);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) return undefined;
  const bumps: TagBump[] = [];
  for (const item of parsed) {
    if (!Array.isArray(item)) return undefined;
    const [tag, version]: unknown[] = item;
    if (typeof tag !== 'string' || typeof version !== 'string') return undefined;
    bumps.push({ tag, version });
  }
  return bumps;
}

/**
 * Bumps over Redis pub/sub. A message published while a subscriber is disconnected is lost, and the TTL bounds what that
 * leaves stale; after every subscription the bus tells its gap listeners, and CacheService drops what it holds in
 * memory. Nobody ranks it: it is the bus only where cache.bus names it.
 */
@Singleton()
@Injectable(TagBus)
export class RedisTagBus extends TagBus {
  @Autoinject(Container)
  protected Container: IContainer;

  private connecting: Promise<RedisCacheConnection> | undefined;
  private readonly deliveries = new Set<Delivery>();
  private readonly gapListeners = new Set<() => void>();
  private subscriptions = 0;
  private refusedDelay = 0;
  private refusedRetry: ReturnType<typeof setTimeout> | undefined;

  /** Listens on `connection` instead of the container's; for a second bus of one process in a test. */
  public useConnection(connection: RedisCacheConnection): this {
    this.connecting = Promise.resolve(this.listen(connection));
    return this;
  }

  public async publish(bumps: readonly TagBump[]): Promise<void> {
    if (bumps.length === 0) return;
    const connection = await this.connection();
    await connection.client.publish(bumpChannel(connection.keyPrefix), encodeBumps(bumps));
  }

  public subscribe(fn: Delivery): () => void {
    // A wrapper keeps two subscriptions of one function apart.
    const entry: Delivery = (bumps) => fn(bumps);
    this.deliveries.add(entry);
    this.connection().catch((error: unknown) => warnCache({ error }, 'cache-redis: the tag bus cannot reach its connection'));
    return () => {
      this.deliveries.delete(entry);
    };
  }

  public onGap(fn: () => void): () => void {
    const entry = (): void => fn();
    this.gapListeners.add(entry);
    return () => {
      this.gapListeners.delete(entry);
    };
  }

  // TagBus is not a DI service, so the bus cannot resolve its connection when it is created. The container answers a
  // promise only while the connection is not resolved yet, the instance itself afterwards.
  private connection(): Promise<RedisCacheConnection> {
    if (this.connecting === undefined) {
      const connecting = (async () => this.listen(await this.Container.resolve(RedisCacheConnection)))();
      this.connecting = connecting;
      connecting.catch(() => {
        if (this.connecting === connecting) this.connecting = undefined;
      });
    }
    return this.connecting;
  }

  private listen(connection: RedisCacheConnection): RedisCacheConnection {
    const channel = bumpChannel(connection.keyPrefix);
    const subscriber = connection.createSubscriber();
    subscriber.on('message', (from: string, message: string) => {
      if (from === channel) this.deliver(message);
    });
    subscriber.on('ready', () => {
      clearTimeout(this.refusedRetry);
      void this.resubscribe(subscriber, channel);
    });
    subscriber.on('close', () => clearTimeout(this.refusedRetry));
    return connection;
  }

  // The gap is reported once the subscription is live: a bump published before that would otherwise be lost again.
  private async resubscribe(subscriber: Redis, channel: string): Promise<void> {
    try {
      await subscriber.subscribe(channel);
    } catch (error) {
      // Redis answered, so a new connection would get the same answer (an ACL user without the channel): reconnecting
      // at once would loop forever, so the bus asks again on this connection, more slowly each time.
      if (error instanceof ReplyError) {
        if (this.refusedDelay === 0) warnCache({ error, channel }, `cache-redis: Redis refused SUBSCRIBE ${channel}; asking again with a growing delay, and this process hears no invalidation of another meanwhile`);
        this.refusedDelay = Math.min(Math.max(this.refusedDelay * 2, 1000), 30_000);
        clearTimeout(this.refusedRetry);
        this.refusedRetry = setTimeout(() => void this.resubscribe(subscriber, channel), this.refusedDelay);
        this.refusedRetry.unref();
        return;
      }
      warnCache({ error, channel }, `cache-redis: subscribing to ${channel} failed; reconnecting to try again`);
      subscriber.disconnect(true);
      return;
    }
    this.refusedDelay = 0;
    this.subscriptions += 1;
    if (this.subscriptions > 1) warnCache({ channel }, `cache-redis: subscribed to ${channel} again; bumps published meanwhile are lost, so this process drops what it holds in memory`);
    for (const fn of [...this.gapListeners]) {
      try {
        fn();
      } catch (error) {
        warnCache({ error }, 'cache-redis: a gap listener failed');
      }
    }
  }

  private deliver(message: string): void {
    const bumps = decodeBumps(message);
    if (bumps === undefined) {
      warnCache({ message: message.slice(0, 200) }, 'cache-redis: a message on the bump channel is not a list of bumps; ignored');
      return;
    }
    for (const fn of [...this.deliveries]) {
      try {
        fn(bumps);
      } catch (error) {
        warnCache({ error }, 'cache-redis: a tag bus subscriber failed');
      }
    }
  }
}
