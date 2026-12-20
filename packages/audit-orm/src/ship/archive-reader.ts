import { AuditReader } from '@spinajs/audit';
import type { AuditFilter, AuditPage, AuditSubject, StoredAuditEvent, TrailConfig } from '@spinajs/audit';
import { Injectable } from '@spinajs/di';
import type { OrmDriver } from '@spinajs/orm';

import { findConnection } from '../rows.js';
import { TableAuditReader } from '../table-reader.js';
import { archiveDriver } from './archive.js';

// The shipper files events under the driver's own name; a trail or a caller may name an alias of it, such as `default`.
const named = (connection: string): string => findConnection(connection)?.Options.Name ?? connection;
const withSource = (trail: TrailConfig): TrailConfig => ({ ...trail, connection: named(trail.connection) });

/**
 * Reads a shipping trail's archive table on its archive connection; `source` selects the connection the events were
 * recorded on. `seq` is the arrival order in the archive, unrelated to the buffer's.
 */
@Injectable(AuditReader)
export class ArchiveAuditReader extends TableAuditReader {
  protected override driver(trail: TrailConfig): OrmDriver {
    return archiveDriver(trail);
  }

  protected override hasSourceColumn(): boolean {
    return true;
  }

  override list(trail: TrailConfig, filter: AuditFilter, by?: 'seq' | 'at'): Promise<readonly StoredAuditEvent[]> {
    return super.list(withSource(trail), filter.source === undefined ? filter : { ...filter, source: named(filter.source) }, by);
  }

  /**
   * Without `filter.source`, every source that holds events of `filter`: the trail's own first (as `connection`
   * undefined), then the others by name. It reads what an erasure without a source blanks.
   */
  override async *listEach(trail: TrailConfig, filter: AuditFilter): AsyncGenerator<AuditPage> {
    if (filter.source !== undefined) {
      yield* super.listEach(trail, filter);
      return;
    }
    const own = named(trail.connection);
    const sources = await this.sources(trail, filter);
    if (sources.includes(own)) yield* super.listEach(trail, filter);
    for (const source of sources) {
      if (source !== own) yield* this.storedPages(trail, filter, source);
    }
  }

  // `source` is a name the archive holds, so it is not resolved as an alias of a local connection, as `list` resolves a caller's.
  private async *storedPages(trail: TrailConfig, filter: AuditFilter, source: string): AsyncGenerator<AuditPage> {
    let afterSeq = filter.afterSeq;
    for (;;) {
      const events = await super.list({ ...trail, connection: source }, { ...filter, afterSeq, order: 'asc' });
      if (events.length === 0) return;
      yield { connection: source, events };
      if (events.length < filter.limit) return;
      afterSeq = events[events.length - 1].seq;
    }
  }

  override redact(trail: TrailConfig, subject: AuditSubject, source?: string): Promise<number> {
    return super.redact(trail, subject, source === undefined ? undefined : named(source));
  }

  override redactDataSubject(trail: TrailConfig, dataSubject: string, source?: string): Promise<number> {
    return super.redactDataSubject(trail, dataSubject, source === undefined ? undefined : named(source));
  }

  override redactSubjects(trail: TrailConfig, type: string, ids: readonly string[], source?: string): Promise<ReadonlyMap<string, number>> {
    return super.redactSubjects(trail, type, ids, source === undefined ? undefined : named(source));
  }

  override prune(trail: TrailConfig, before: Date, source?: string): Promise<number> {
    return super.prune(trail, before, source === undefined ? undefined : named(source));
  }
}
