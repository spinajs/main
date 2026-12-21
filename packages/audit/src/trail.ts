import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';

import { AUDIT_WIDTHS } from './contracts.js';
import type { AuditFilter, AuditPage, AuditPinnedHead, AuditQuery, AuditReader, AuditSubject, AuditTrail, AuditVerification, AuditVerifyReport, StoredAuditEvent, TrailConfig } from './contracts.js';
import type { RecordErasure } from './erasure.js';
import { AuditConfigError, AuditNotSupported } from './errors.js';
import { quoted } from './guards.js';
import { auditHash, hasHashSecret } from './mask.js';
import { auditStore } from './stores.js';

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 1000;
const TRACE_ID = /^[0-9a-f]{32}$/;

async function readerOf(config: TrailConfig, operation: string, container: IContainer): Promise<AuditReader> {
  const store = await auditStore(config, container);
  const reader = await store.reader(config);
  if (!reader) throw new AuditNotSupported(`audit: trail ${quoted(config.name)} (store ${store.constructor.name}) cannot be read from this application (${operation})`);
  return reader;
}

/** The value a trail stores for `dataSubject`: itself, or its keyed hash on a trail that hashes it. */
function dataSubjectLookup(config: TrailConfig, dataSubject: string, container: IContainer): string {
  if (dataSubject.length === 0 || dataSubject.length > AUDIT_WIDTHS.data_subject) throw new AuditConfigError(`audit: dataSubject must be 1 to ${AUDIT_WIDTHS.data_subject} characters`);
  if (config.omit.includes('dataSubject') || config.mask.includes('dataSubject')) {
    throw new AuditConfigError(`audit: trail ${quoted(config.name)} masks or omits dataSubject; it cannot be read or erased by data subject`);
  }
  if (!config.hash.includes('dataSubject')) return dataSubject;
  if (!hasHashSecret(container)) {
    throw new AuditConfigError(`audit: trail ${quoted(config.name)} hashes dataSubject without audit.hashKey.secret; a key that is random per process cannot find the events, so it cannot be read or erased by data subject`);
  }
  return auditHash(dataSubject, container);
}

// A reader written before AuditFilter.dataSubject ignores the key and would hand out other people's events.
function ownEvents(config: TrailConfig, reader: AuditReader, lookup: string, events: readonly StoredAuditEvent[]): readonly StoredAuditEvent[] {
  if (events.some((e) => e.dataSubject !== lookup)) throw new AuditNotSupported(`audit: the reader ${reader.constructor.name} of trail ${quoted(config.name)} does not filter by dataSubject`);
  return events;
}

// A reader written before AuditFilter.beforeSeq ignores it and would hand the same page out again.
function belowSeq(config: TrailConfig, reader: AuditReader, beforeSeq: number | undefined, events: readonly StoredAuditEvent[]): readonly StoredAuditEvent[] {
  if (beforeSeq !== undefined && events.some((e) => e.seq >= beforeSeq)) throw new AuditNotSupported(`audit: the reader ${reader.constructor.name} of trail ${quoted(config.name)} does not filter by beforeSeq`);
  return events;
}

function oneConnection(config: TrailConfig, operation: string, query: AuditQuery): void {
  if (query.beforeSeq !== undefined && query.source === undefined) {
    throw new AuditConfigError(`audit: beforeSeq is a position on one connection, and ${operation} reads trail ${quoted(config.name)} on every connection its reader walks; pass query.source to read one of them`);
  }
}

function pageLimit(query: AuditQuery): number {
  const limit = query.limit ?? DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new AuditConfigError(`audit: limit must be an integer from 1 to ${MAX_LIMIT}`);
  return limit;
}

/** One page of a trail by `seq`, oldest first unless `query.order` is 'desc'; `limit` defaults to 100 and is at most 1000. */
export async function listAudit(config: TrailConfig, operation: string, by: Pick<AuditFilter, 'actor' | 'subject' | 'subjectType' | 'traceId' | 'dataSubject'>, query: AuditQuery = {}, container: IContainer = DI.RootContainer): Promise<readonly StoredAuditEvent[]> {
  const limit = pageLimit(query);
  const reader = await readerOf(config, operation, container);
  // `query.subjectType` travels in the spread; a `by` that names one wins.
  return belowSeq(config, reader, query.beforeSeq, await reader.list(config, { ...query, ...by, order: query.order === 'desc' ? 'desc' : 'asc', limit }));
}

/**
 * Why `about` would refuse trail `config` before it asks the trail's reader; undefined when it would ask it. What the
 * reader itself refuses, such as an unknown `connection` or `archiveConnection`, shows only on the first read.
 */
export async function aboutUnavailable(config: TrailConfig, container: IContainer = DI.RootContainer): Promise<string | undefined> {
  try {
    dataSubjectLookup(config, 'probe:0', container);
    await readerOf(config, 'about', container);
    return undefined;
  } catch (err) {
    if (err instanceof AuditConfigError || err instanceof AuditNotSupported) return err.message;
    throw err;
  }
}

export class StoreAuditTrail implements AuditTrail {
  constructor(private readonly recordErasure: RecordErasure, public readonly config: TrailConfig, private readonly container: IContainer = DI.RootContainer) {}

  byActor(actor: string, query?: AuditQuery): Promise<readonly StoredAuditEvent[]> {
    return listAudit(this.config, 'byActor', { actor }, query, this.container);
  }

  of(subject: AuditSubject, query?: AuditQuery): Promise<readonly StoredAuditEvent[]> {
    return listAudit(this.config, 'of', { subject }, query, this.container);
  }

  byTrace(traceId: string, query?: AuditQuery): Promise<readonly StoredAuditEvent[]> {
    if (!TRACE_ID.test(traceId)) return Promise.reject(new AuditConfigError(`audit: ${quoted(traceId)} is not a trace id`));
    return listAudit(this.config, 'byTrace', { traceId }, query, this.container);
  }

  since(seq: number, query?: AuditQuery): Promise<readonly StoredAuditEvent[]> {
    return listAudit(this.config, 'since', {}, { ...query, afterSeq: Math.max(seq, query?.afterSeq ?? seq) }, this.container);
  }

  async *sinceEach(seq: number, query: AuditQuery = {}): AsyncGenerator<AuditPage> {
    oneConnection(this.config, 'sinceEach', query);
    const afterSeq = Math.max(seq, query.afterSeq ?? seq);
    if (afterSeq > 0 && query.source === undefined) {
      throw new AuditConfigError(`audit: afterSeq is a position on one connection, and sinceEach reads trail ${quoted(this.config.name)} on every connection its reader walks; pass query.source to resume one of them`);
    }
    const limit = pageLimit(query);
    const reader = await readerOf(this.config, 'sinceEach', this.container);
    for await (const page of reader.listEach(this.config, { ...query, afterSeq, order: 'asc', limit })) {
      belowSeq(this.config, reader, query.beforeSeq, page.events);
      yield page;
    }
  }

  async forget(subject: AuditSubject, source?: string): Promise<number> {
    const reader = await readerOf(this.config, 'forget', this.container);
    let total = 0;
    for await (const { connection, redacted } of reader.redactEach(this.config, subject, source)) {
      await this.recordErasure([{ subject, redacted }], { trail: this.config.name, connection });
      total += redacted;
    }
    return total;
  }

  async about(dataSubject: string, query: AuditQuery = {}, source?: string): Promise<readonly StoredAuditEvent[]> {
    const lookup = dataSubjectLookup(this.config, dataSubject, this.container);
    const filter: AuditFilter = { ...query, ...(source === undefined ? {} : { source }), dataSubject: lookup, order: query.order === 'desc' ? 'desc' : 'asc', limit: pageLimit(query) };
    const reader = await readerOf(this.config, 'about', this.container);
    return belowSeq(this.config, reader, query.beforeSeq, ownEvents(this.config, reader, lookup, await reader.list(this.config, filter)));
  }

  async *aboutEach(dataSubject: string, query: AuditQuery = {}): AsyncGenerator<AuditPage> {
    oneConnection(this.config, 'aboutEach', query);
    const lookup = dataSubjectLookup(this.config, dataSubject, this.container);
    const limit = pageLimit(query);
    const reader = await readerOf(this.config, 'aboutEach', this.container);
    for await (const page of reader.listEach(this.config, { ...query, dataSubject: lookup, order: 'asc', limit })) {
      yield { ...page, events: belowSeq(this.config, reader, query.beforeSeq, ownEvents(this.config, reader, lookup, page.events)) };
    }
  }

  async forgetDataSubject(dataSubject: string, source?: string): Promise<number> {
    const lookup = dataSubjectLookup(this.config, dataSubject, this.container);
    const reader = await readerOf(this.config, 'forgetDataSubject', this.container);
    let total = 0;
    for await (const { connection, redacted } of reader.redactDataSubjectEach(this.config, lookup, source)) {
      // Masked like any event's dataSubject, so on every trail it ends up equal to `lookup`.
      await this.recordErasure([{ subject: { type: 'data_subject', id: lookup }, redacted, dataSubject }], { trail: this.config.name, connection });
      total += redacted;
    }
    return total;
  }

  async forgetSubjects(type: string, ids: readonly string[], source?: string): Promise<number> {
    const reader = await readerOf(this.config, 'forgetSubjects', this.container);
    let total = 0;
    for await (const { connection, redacted } of reader.redactSubjectsEach(this.config, type, ids, source)) {
      const erasures = [...redacted].map(([id, count]) => ({ subject: { type, id }, redacted: count }));
      if (erasures.length > 0) await this.recordErasure(erasures, { trail: this.config.name, connection });
      total += erasures.reduce((sum, e) => sum + e.redacted, 0);
    }
    return total;
  }

  async verify(source?: string, pinned?: AuditPinnedHead): Promise<AuditVerifyReport> {
    const reader = await this.verifier('verify');
    if (!reader.verify) throw this.cannotVerify(reader);
    return reader.verify(this.config, source, pinned);
  }

  async *verifyEach(): AsyncGenerator<AuditVerification> {
    const reader = await this.verifier('verifyEach');
    if (!reader.verify) throw this.cannotVerify(reader);
    yield* reader.verifyEach(this.config);
  }

  private async verifier(operation: string): Promise<AuditReader> {
    const { name, integrity } = this.config;
    if (integrity !== 'sealed') throw new AuditNotSupported(`audit: trail ${quoted(name)} is not sealed, so it has nothing to verify (audit.trails.${name}.integrity)`);
    return readerOf(this.config, operation, this.container);
  }

  private cannotVerify(reader: AuditReader): AuditNotSupported {
    return new AuditNotSupported(`audit: the reader ${reader.constructor.name} of trail ${quoted(this.config.name)} cannot verify seals`);
  }
}
