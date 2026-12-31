import { Autoinject, Injectable, Singleton } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';
import { MessageTransport } from '@spinajs/message-bus';
import type { BusEnvelope } from '@spinajs/message-bus';
import { safeParse } from '@spinajs/util';
import { ReplyError } from 'ioredis';
import { RedisCacheConnection } from './connection.js';
import { messageChannel } from './keys.js';

const KEEP_ALIVE_MS = 30_000;
const REFUSED_RETRY_MS = 5000;

const isEnvelope = (value: unknown): value is BusEnvelope => {
  const { origin, tags } = (value ?? {}) as Partial<Record<keyof BusEnvelope, unknown>>;
  return typeof origin === 'string' && Array.isArray(tags) && tags.every((tag) => typeof tag === 'string');
};

/** Messages over Redis pub/sub: only a process that listens at that moment hears one. */
@Singleton()
@Injectable(MessageTransport)
export class RedisMessageTransport extends MessageTransport {
  @Autoinject(RedisCacheConnection)
  protected Connection: RedisCacheConnection;

  @Logger('cache')
  protected Log: Log;

  public async send(message: BusEnvelope): Promise<void> {
    await this.Connection.run((client) => client.publish(messageChannel(this.Connection.keyPrefix), JSON.stringify(message)));
  }

  /** While Redis is not reachable it waits and does not reject: ioredis connects again by itself. */
  public async listen(receive: (message: BusEnvelope) => void, gap: () => void): Promise<() => void> {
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
      this.Log.warnOnce(`unreadable:${channel}`, { channel, length: text.length }, 'cache-redis: dropped a message that it cannot read');
    });

    return new Promise((resolve) => {
      let live = false;
      let failed = false;
      let retry: NodeJS.Timeout | undefined;
      const subscribe = async (): Promise<void> => {
        try {
          await subscriber.subscribe(channel);
        } catch (error) {
          // The shutdown cut it off.
          if (subscriber.status === 'end') return;
          if (!failed) this.Log.warn({ error, channel }, 'cache-redis: cannot subscribe to the message channel, trying again; this process hears no other process meanwhile');
          failed = true;
          // Redis answered (an ACL user without the channel) and would answer a new connection the same.
          if (error instanceof ReplyError) retry = setTimeout(() => void subscribe(), REFUSED_RETRY_MS).unref();
          else subscriber.disconnect(true);
          return;
        }
        failed = false;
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
}
