import { Autoinject, Injectable, Singleton } from '@spinajs/di';
import { MessageTransport } from '@spinajs/message-bus';
import type { BusEnvelope } from '@spinajs/message-bus';
import { CacheTagLog } from './tag-log.js';
import { TagLogTail } from './tag-log-tail.js';

// Marks the rows of a message; those of DbTagBus carry the version of their bump. Each of the two skips the rows of the
// other, or a listener on both would get a tag twice.
export const MESSAGE_STAMP = '';

/** Messages travel through cache_tag_log: written in the transaction in scope, read by every process once per poll. */
@Singleton()
@Injectable(MessageTransport)
export class DbMessageTransport extends MessageTransport {
  @Autoinject(CacheTagLog)
  protected TagLog: CacheTagLog;

  @Autoinject(TagLogTail)
  protected Tail: TagLogTail;

  /** Written on cache.orm.tagLog.connection; without an Orm the message stays in this process. */
  public async send({ origin, tags }: BusEnvelope): Promise<void> {
    const driver = this.TagLog.connection();
    if (driver !== undefined) await this.TagLog.append(driver, tags.map((tag) => ({ tag, version: MESSAGE_STAMP })), origin);
  }

  public override async afterCommit(work: () => Promise<void>): Promise<void> {
    const transactions = this.TagLog.connection()?.Transactions;
    // Outside a transaction the ORM runs the work at once, and the listeners would hear the message twice.
    if (transactions?.InScope !== undefined) await transactions.afterCommit(work);
  }

  public async listen(receive: (message: BusEnvelope) => void): Promise<() => void> {
    this.Tail.start((rows) => {
      const messages = rows.filter((row) => row.stamp === MESSAGE_STAMP);
      for (const [origin, own] of Map.groupBy(messages, (row) => row.origin)) receive({ origin, tags: own.map((row) => row.tag) });
      return messages.length;
    });
    return () => this.Tail.stop();
  }

  /** Reads every log once and hands over what was appended; returns the number of rows. */
  public poll(): Promise<number> {
    return this.Tail.poll();
  }
}
