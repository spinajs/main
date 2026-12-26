import { AuditConfigError, AuditNotSupported, AuditReader, AuditStore, AuditWriteFailed } from '@spinajs/audit';
import type { AuditAppend, AuditFilter, AuditPage, AuditPinnedHead, AuditRedaction, AuditSubject, AuditSubjectsRedaction, AuditVerifyReport, StoredAuditEvent, TrailConfig } from '@spinajs/audit';
import { DI, Injectable } from '@spinajs/di';
import { Log } from '@spinajs/log-common';
import { Orm } from '@spinajs/orm';
import type { OrmDriver } from '@spinajs/orm';
import { quote } from '@spinajs/util';

import { insertForWrite, joinsCallerOn, writeDriver } from '../orm-store.js';
import { findConnection } from '../rows.js';
import { blankBuffered, blankBufferedDataSubject, blankBufferedSubjects, bufferRows } from './outbox.js';
import { distinctConnections, namedService } from './services.js';
import { AUDIT_OUTBOX_TABLE, AUDIT_TRAIL_WIDTH } from './table.js';

/**
 * Reads a shipping trail where its sink put it. Events still in the buffer are not merged in: a read sees an event
 * once it was shipped. An erasure also blanks what is still buffered: on `source`, or without one on every connection that
 * buffers, because transactional events are buffered on the connection of each audited write.
 */
export class ShippedAuditReader extends AuditReader {
  constructor(private readonly shipped: AuditReader) {
    super();
  }

  list(trail: TrailConfig, filter: AuditFilter): Promise<readonly StoredAuditEvent[]> {
    return this.shipped.list(trail, filter);
  }

  override listEach(trail: TrailConfig, filter: AuditFilter): AsyncGenerator<AuditPage> {
    return this.shipped.listEach(trail, filter);
  }

  /** A `source` that is no connection here names a shipping application's connection: only the destination holds its events. */
  async redact(trail: TrailConfig, subject: AuditSubject, source?: string): Promise<number> {
    let pending = 0;
    for (const driver of await this.buffers(source)) pending += await blankBuffered(driver, trail.name, subject);
    return pending + (await this.shipped.redact(trail, subject, source));
  }

  override async *redactEach(trail: TrailConfig, subject: AuditSubject, source?: string): AsyncGenerator<AuditRedaction> {
    const connection = await this.recordOn(trail, source);
    yield { connection, redacted: await this.redact(trail, subject, source) };
  }

  async redactDataSubject(trail: TrailConfig, dataSubject: string, source?: string): Promise<number> {
    let pending = 0;
    for (const driver of await this.buffers(source)) pending += await blankBufferedDataSubject(driver, trail.name, dataSubject);
    return pending + (await this.shipped.redactDataSubject(trail, dataSubject, source));
  }

  override async *redactDataSubjectEach(trail: TrailConfig, dataSubject: string, source?: string): AsyncGenerator<AuditRedaction> {
    const connection = await this.recordOn(trail, source);
    yield { connection, redacted: await this.redactDataSubject(trail, dataSubject, source) };
  }

  /** The buffered and the shipped count of each subject, added. */
  async redactSubjects(trail: TrailConfig, type: string, ids: readonly string[], source?: string): Promise<ReadonlyMap<string, number>> {
    const total = new Map<string, number>();
    const add = (counts: ReadonlyMap<string, number>): void => counts.forEach((n, id) => total.set(id, (total.get(id) ?? 0) + n));
    for (const driver of await this.buffers(source)) add(await blankBufferedSubjects(driver, trail.name, type, ids));
    add(await this.shipped.redactSubjects(trail, type, ids, source));
    return total;
  }

  override async *redactSubjectsEach(trail: TrailConfig, type: string, ids: readonly string[], source?: string): AsyncGenerator<AuditSubjectsRedaction> {
    const connection = await this.recordOn(trail, source);
    yield { connection, redacted: await this.redactSubjects(trail, type, ids, source) };
  }

  /**
   * Where the erasure record goes. The record of a foreign `source` is buffered on the trail's connection, where the
   * queue consumer looks for pending erasures. A foreign name the destination holds nothing under may be a mistyped
   * connection: it is logged.
   */
  private async recordOn(trail: TrailConfig, source: string | undefined): Promise<string | undefined> {
    if (source === undefined || findConnection(source) !== undefined) return source;
    if ((await this.shipped.list(trail, { source, order: 'asc', limit: 1 })).length === 0) {
      DI.resolve(Log, ['audit-ship']).warn({ trail: trail.name, source }, 'audit: forget on trail ${trail} names source ${source}, which is neither a connection of this application nor a source the destination holds events of; nothing was erased under it');
    }
    return undefined;
  }

  /** The buffers an erasure reaches: the connection `source` names here, if any; without a `source` every connection that buffers. */
  private async buffers(source: string | undefined): Promise<OrmDriver[]> {
    const local = source === undefined ? undefined : findConnection(source);
    const found: OrmDriver[] = [];
    for (const driver of source === undefined ? distinctConnections() : local === undefined ? [] : [local]) {
      if (await driver.schema().tableExists(AUDIT_OUTBOX_TABLE)) found.push(driver);
    }
    return found;
  }

  prune(trail: TrailConfig, before: Date, source?: string): Promise<number> {
    return this.shipped.prune(trail, before, source);
  }

  async verify(trail: TrailConfig, source?: string, pinned?: AuditPinnedHead): Promise<AuditVerifyReport> {
    if (!this.shipped.verify) throw new AuditNotSupported(`audit: the reader ${this.shipped.constructor.name} of trail ${quote(trail.name)} cannot verify seals`);
    return this.shipped.verify(trail, source, pinned);
  }
}

/**
 * A trail in the buffer table: transactional events on the audited write's connection, every other event on the connection the write names, else the trail's.
 * A confirmed event joins a transaction the caller holds open on a driver that serves one transaction at a time, as in TableAuditStore.
 */
@Injectable(AuditStore)
export class OutboxAuditStore extends AuditStore {
  override readonly joinsTransaction = true;

  override joinsCaller(trail: TrailConfig, connection: string | undefined): boolean {
    return joinsCallerOn(trail, connection);
  }

  async append(write: AuditAppend): Promise<void> {
    const { trail, events } = write;
    if (trail.name.length > AUDIT_TRAIL_WIDTH) throw new AuditConfigError(`audit: trail name ${quote(trail.name)} is longer than ${AUDIT_TRAIL_WIDTH} characters and cannot be buffered`);
    const driver = writeDriver(write, 'OutboxAuditStore');
    try {
      await insertForWrite(driver, write, AUDIT_OUTBOX_TABLE, bufferRows(trail.name, events));
    } catch (err) {
      if (err instanceof AuditWriteFailed) throw err;
      throw new AuditWriteFailed(`audit: buffering ${events.length} event(s) of trail ${quote(trail.name)} in ${AUDIT_OUTBOX_TABLE} on connection ${quote(driver.Options.Name)} failed; is the table migrated there (AuditOutboxTableMigration)?`, err);
    }
  }

  async reader(trail: TrailConfig): Promise<AuditReader | undefined> {
    if (trail.reader === undefined) return undefined;
    // As in TableAuditStore: an archive reader needs the connections, an erasure needs those that buffer.
    await DI.resolve(Orm);
    return new ShippedAuditReader(await namedService(AuditReader, trail.reader, `audit.trails.${trail.name}.reader`));
  }
}
