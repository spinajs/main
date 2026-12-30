import { Autoinject, Injectable, Singleton } from '@spinajs/di';
import { Log, Logger, Perf } from '@spinajs/log-common';
import { MessageTransport } from '@spinajs/message-bus';
import type { BusEnvelope } from '@spinajs/message-bus';
import { backoffDelayMs, safeParse } from '@spinajs/util';
import { ReplyError } from 'ioredis';
import { RedisCacheConnection } from './connection.js';
import { messageChannel } from './keys.js';

const KEEP_ALIVE_MS = 30_000;
const REFUSED_BACKOFF = { free: 1, baseDelayMs: 1000, maxDelayMs: 30_000 };

const isEnvelope = (value: unknown): value is BusEnvelope => {
  const { origin, tags } = (value ?? {}) as Partial<Record<keyof BusEnvelope, unknown>>;
  return typeof origin === 'string' && Array.isArray(tags) && tags.every((tag) => typeof tag === 'string');
};

/** Messages over Redis pub/sub: only a process that listens at that moment hears one. An application registers it as its `MessageTransport`. */
@Singleton()
@Injectable()
export class RedisMessageTransport extends MessageTransport {
  @Autoinject(RedisCacheConnection)
  protected Connection: RedisCacheConnection;

  @Logger('cache')
  protected Log: Log;

  private disposed = false;

  public async send(message: BusEnvelope): Promise<void> {
    await this.Connection.run((client) => client.publish(messageChannel(this.Connection.keyPrefix), JSON.stringify(message)));
  }

  /** While Redis is not reachable it waits and does not reject: ioredis connects again by itself. */
  public async listen(receive: (message: BusEnvelope) => void, gap: () => void): Promise<() => void> {
    if (this.disposed) throw new Error('the Redis message transport is disposed');
    const channel = messageChannel(this.Connection.keyPrefix);
    // ioredis does not tell when its own new subscription is live, and a gap reported before that would miss messages.
    // A lazy connection would never open, since only 'ready' subscribes. It only reads, so without a keep-alive (ioredis
    // leaves the delay to the system, two hours on Linux) nobody notices when a firewall drops it.
    const subscriber = this.Connection.duplicate(
      { autoResubscribe: false, lazyConnect: false, keepAlive: this.Connection.client.options.keepAlive || KEEP_ALIVE_MS },
      'cache-redis: the connection that listens for messages failed; this process hears no other process until it is back',
    );
    subscriber.on('message', (_channel: string, text: string) => {
      const message = safeParse<unknown>(text, undefined);
      if (isEnvelope(message)) return receive(message);
      Perf.count('messageBus.unreadable', 1);
      this.Log.warnOnce(`unreadable:${channel}`, { channel, length: text.length }, 'cache-redis: dropped a message that this version cannot read; the next ones are only counted');
    });

    return new Promise((resolve) => {
      let live = false;
      let failures = 0;
      let retry: NodeJS.Timeout | undefined;
      const subscribe = async (): Promise<void> => {
        try {
          await subscriber.subscribe(channel);
        } catch (error) {
          if (this.disposed) return;
          failures += 1;
          if (failures === 1) this.Log.warn({ error, channel }, 'cache-redis: cannot subscribe to the message channel, trying again; this process hears no other process meanwhile');
          // Redis answered (an ACL user without the channel) and would answer a new connection the same.
          if (error instanceof ReplyError) retry = setTimeout(() => void subscribe(), backoffDelayMs(REFUSED_BACKOFF, failures)).unref();
          else subscriber.disconnect(true);
          return;
        }
        failures = 0;
        if (live) gap();
        live = true;
        // disconnect() on an ended client starts a timer that keeps the process alive for two seconds.
        resolve(() => {
          if (subscriber.status !== 'end') subscriber.disconnect();
        });
      };
      subscriber.on('ready', () => void subscribe());
      subscriber.on('close', () => clearTimeout(retry));
    });
  }

  public override async dispose(): Promise<void> {
    this.disposed = true;
    await super.dispose();
  }
}
