import { CACHE_METRICS, CacheService } from '@spinajs/cache';
import { Injectable, LazyInject, Singleton } from '@spinajs/di';
import { Log, Logger, Perf } from '@spinajs/log-common';
import { MessageBus } from '@spinajs/message-bus';
import type { BusChannel } from '@spinajs/message-bus';
import type { OrmDriver } from '@spinajs/orm';
import { DbMessageTransport } from './db-message-transport.js';
import { CacheTagLogWriteFailed } from './errors.js';

const NOT_SENT = 'cache-orm: publish failed; entries that read the written rows may stay until their TTL';

/** Sends the tags of a write over the message bus: in the write's transaction where the transport can, else after its commit. */
@Singleton()
@Injectable()
export class WriteTagPublisher {
  // Lazy: this service sits in the root, which has no Configuration for a cache when the application is in a child container.
  @LazyInject(CacheService)
  protected Cache: CacheService | Promise<CacheService>;

  @Logger('cache')
  protected Log: Log;

  /** With no driver, for an application without an Orm, it invalidates at once. For a write it throws only CacheTagLogWriteFailed. */
  public async publish(driver: OrmDriver | undefined, tags: readonly string[]): Promise<void> {
    if (tags.length === 0) return;
    if (driver === undefined) return (await this.Cache).invalidate(tags);
    try {
      // The bus of the Orm that made the write: the ORM resolves its middlewares, and so this service, from the root.
      const bus = driver.Container.resolve(MessageBus);
      const transport = await bus.transport();
      if (transport instanceof DbMessageTransport) await this.sendThrough(bus, transport.on(driver), tags);
      // Dropped by a rollback and by the rollback of a savepoint it was queued in; at once outside a transaction.
      else await driver.Transactions.afterCommit(async () => (await driver.Container.resolve(CacheService)).invalidate(tags));
    } catch (error) {
      if (error instanceof CacheTagLogWriteFailed) throw error;
      this.failed(error);
    }
  }

  /** Counts and logs an invalidation that could not be worked out or sent; the write stands. */
  public failed(error: unknown): void {
    Perf.count(CACHE_METRICS.error, 1, { layer: 'orm', op: 'publish' });
    this.Log.warn({ op: 'publish', error }, NOT_SENT);
  }

  private async sendThrough(bus: MessageBus, channel: BusChannel, tags: readonly string[]): Promise<void> {
    try {
      await bus.publishThrough(channel, tags);
    } catch (error) {
      if (error instanceof CacheTagLogWriteFailed) throw error;
      // The bus has counted it.
      this.Log.warn({ op: 'publish', error }, NOT_SENT);
    }
  }
}
