import { AsyncService } from '@spinajs/di';
import type { Log } from '@spinajs/log-common';
import { settleWithin } from '@spinajs/util';
import { Redis } from 'ioredis';
import type { ChainableCommander, RedisOptions } from 'ioredis';
import { withoutArguments } from './errors.js';

/** ioredis options, and a URL; what the URL names wins over the option of the same name. */
export type RedisConnectionOptions = RedisOptions & { readonly url?: string };

const QUIT_TIMEOUT_MS = 1000;

/**
 * The Redis connection of one package, opened from that package's own configuration section. It adds no option of its
 * own: a time or retry limit that suits a cache would sign people out of a session store.
 */
export abstract class RedisConnection extends AsyncService {
  /** `@Logger` in the subclass. */
  protected abstract Log: Log;

  /** `@Config` in the subclass. */
  protected abstract Options: RedisConnectionOptions;

  /** For what is no command, such as `status` or `options`. Commands go through {@link run}, which cleans their errors. */
  public client: Redis;

  private readonly clients: Redis[] = [];

  public async resolve(): Promise<void> {
    const { url, ...options } = this.clientOptions();
    try {
      this.client = this.watch(this.createClient(url, options));
    } catch (error) {
      throw withoutArguments(error);
    }
    await super.resolve();
  }

  /** Waits at most one second for Redis; commands still open then fail. */
  public async dispose(): Promise<void> {
    await Promise.all(this.clients.splice(0).map((client) => this.close(client)));
    await super.dispose();
  }

  /** Runs commands. The error of a failed one keeps its class and message, and loses the command's arguments. */
  public async run<T>(commands: (client: Redis) => Promise<T>): Promise<T> {
    try {
      return await commands(this.client);
    } catch (error) {
      throw withoutArguments(error);
    }
  }

  /** Runs the commands `fill` queues in one MULTI and answers their replies; rejects with the first that failed. */
  public transaction(fill: (multi: ChainableCommander) => void): Promise<unknown[]> {
    return this.run(async (client) => {
      const multi = client.multi();
      fill(multi);
      const replies = await multi.exec();
      if (replies === null) throw new Error('Redis transaction was aborted');
      return replies.map(([error, value]) => {
        if (error) throw error;
        return value;
      });
    });
  }

  /** A second connection with the same options, for SUBSCRIBE; closed with this one. `outage` is its log line. */
  public duplicate(options: Partial<RedisOptions>, outage: string): Redis {
    return this.watch(this.client.duplicate(options), outage);
  }

  /** What the client is built from. */
  protected clientOptions(): RedisConnectionOptions {
    return { ...this.Options };
  }

  protected createClient(url: string | undefined, options: RedisOptions): Redis {
    return url === undefined ? new Redis(options) : new Redis(url, options);
  }

  /** Called once per outage. Override it where an outage is no error, or to say what it costs. */
  protected reportOutage(error: unknown, outage = 'Redis connection error'): void {
    this.Log.error({ error }, outage);
  }

  /** One report per outage: ioredis emits every failed reconnect attempt as an error. */
  private watch(client: Redis, outage?: string): Redis {
    let down = false;
    client.on('error', (error: unknown) => {
      // Cleaned on every attempt: the waiting commands are rejected with this same object.
      withoutArguments(error);
      if (down) return;
      down = true;
      this.reportOutage(error, outage);
    });
    client.on('ready', () => {
      down = false;
    });
    this.clients.push(client);
    return client;
  }

  private async close(client: Redis): Promise<void> {
    // On a client that is not ready, QUIT would wait until Redis is back.
    if (client.status === 'ready' && (await settleWithin(client.quit(), QUIT_TIMEOUT_MS)).status === 'fulfilled') return;
    // Between two attempts ioredis only stops its timer, and waiting and later commands never settle. A new attempt that
    // disconnect() ends at once fails them.
    if (client.status === 'reconnecting') client.connect().catch(() => undefined);
    client.disconnect();
  }
}
