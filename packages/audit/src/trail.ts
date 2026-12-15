import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';

import type { AuditFilter, AuditPinnedHead, AuditQuery, AuditReader, AuditSubject, AuditTrail, AuditVerifyReport, StoredAuditEvent, TrailConfig } from './contracts.js';
import type { RecordErasure } from './erasure.js';
import { AuditConfigError, AuditNotSupported } from './errors.js';
import { quoted } from './guards.js';
import { auditHash } from './mask.js';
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
  if (config.omit.includes('dataSubject') || config.mask.includes('dataSubject')) {
    throw new AuditConfigError(`audit: trail ${quoted(config.name)} masks or omits dataSubject; it cannot be read or erased by data subject`);
  }
  if (!config.hash.includes('dataSubject')) return dataSubject;
  const secret = container.get(Configuration)?.get<unknown>(['audit', 'hashKey', 'secret']);
  if (typeof secret !== 'string' || secret === '') {
    throw new AuditConfigError(`audit: trail ${quoted(config.name)} hashes dataSubject without audit.hashKey.secret; a key that is random per process cannot find the events, so it cannot be read or erased by data subject`);
  }
  return auditHash(dataSubject, container);
}

/** One page of a trail by `seq`, oldest first unless `query.order` is 'desc'; `limit` defaults to 100 and is at most 1000. */
export async function listAudit(config: TrailConfig, operation: string, by: Pick<AuditFilter, 'actor' | 'subject' | 'subjectType' | 'traceId' | 'dataSubject'>, query: AuditQuery = {}, container: IContainer = DI.RootContainer): Promise<readonly StoredAuditEvent[]> {
  const limit = query.limit ?? DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new AuditConfigError(`audit: limit must be an integer from 1 to ${MAX_LIMIT}`);
  // `query.subjectType` travels in the spread; a `by` that names one wins.
  return (await readerOf(config, operation, container)).list(config, { ...query, ...by, order: query.order === 'desc' ? 'desc' : 'asc', limit });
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

  async forget(subject: AuditSubject, source?: string): Promise<number> {
    const reader = await readerOf(this.config, 'forget', this.container);
    let total = 0;
    for await (const { connection, redacted } of reader.redactEach(this.config, subject, source)) {
      await this.recordErasure([{ subject, redacted }], { trail: this.config.name, connection });
      total += redacted;
    }
    return total;
  }

  async about(dataSubject: string, query?: AuditQuery, source?: string): Promise<readonly StoredAuditEvent[]> {
    const lookup = dataSubjectLookup(this.config, dataSubject, this.container);
    return await listAudit(this.config, 'about', { dataSubject: lookup }, source === undefined ? query : { ...query, source }, this.container);
  }

  async forgetDataSubject(dataSubject: string, source?: string): Promise<number> {
    const lookup = dataSubjectLookup(this.config, dataSubject, this.container);
    const reader = await readerOf(this.config, 'forgetDataSubject', this.container);
    let total = 0;
    for await (const { connection, redacted } of reader.redactDataSubjectEach(this.config, lookup, source)) {
      // The record's own dataSubject is masked like any event's, so the raw value is passed and stored as `lookup`.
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
    const { name, integrity } = this.config;
    if (integrity !== 'sealed') throw new AuditNotSupported(`audit: trail ${quoted(name)} is not sealed, so it has nothing to verify (audit.trails.${name}.integrity)`);
    const reader = await readerOf(this.config, 'verify', this.container);
    if (!reader.verify) throw new AuditNotSupported(`audit: the reader ${reader.constructor.name} of trail ${quoted(name)} cannot verify seals`);
    return reader.verify(this.config, source, pinned);
  }
}
