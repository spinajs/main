import { AuditConfigError, AuditReader, AuditWriteFailed } from '@spinajs/audit';
import type { AuditFilter, AuditPage, AuditPinnedHead, AuditRedaction, AuditSubject, AuditSubjectsRedaction, AuditVerification, AuditVerifyReport, StoredAuditEvent, TrailConfig } from '@spinajs/audit';
import { Injectable } from '@spinajs/di';
import type { BuilderContext, IWhereBuilder, OrmDriver, SelectQueryBuilder } from '@spinajs/orm';

import { REDACTED_DATA, SCOPE_COLUMN, blankIds, blankSubjects, exceptErasureRecords, auditConnection, findConnection, ofDataSubject, ofSubject, rowsOf, toStored } from './rows.js';
import { pruneSealed } from './seal/prune.js';
import { ARCHIVE_CLOCK_SKEW_MS, verifyTable } from './seal/verify.js';
import { distinctConnections } from './ship/services.js';
import { trailTableOn } from './trail-tables.js';

const WALKS = { erase: ['forget', 'erased'], read: ['a read', 'read'], verify: ['a verification', 'verified'] } as const;
type WalkPurpose = keyof typeof WALKS;

const DELETE_CHUNK = 500;

/** A read that needs every scope's events: a package that confines statements refuses it inside a narrower scope. */
const unconfined = (trail: TrailConfig): string => `audit trail ${JSON.stringify(trail.name)}`;

function markScope(query: { readonly Context: BuilderContext }, trail: TrailConfig, allScopes: true | undefined): void {
  if (allScopes) query.Context.unconfined = unconfined(trail);
  else query.Context.scopedBy = SCOPE_COLUMN;
}

type Select = SelectQueryBuilder<unknown>;

function scope(select: Select, filter: AuditFilter): void {
  if (filter.kinds !== undefined) select.whereIn('kind', [...filter.kinds]);
  if (filter.actions !== undefined) select.whereIn('action', [...filter.actions]);
  if (filter.subject !== undefined) select.where(ofSubject(filter.subject));
  if (filter.subjectType !== undefined) select.whereExactly('subject_type', filter.subjectType);
  if (filter.actor !== undefined) select.where('actor', filter.actor);
  if (filter.traceId !== undefined) select.where('trace_id', filter.traceId);
  if (filter.dataSubject !== undefined) select.where(ofDataSubject(filter.dataSubject));
}

function span(select: Select, filter: AuditFilter): void {
  if (filter.afterSeq !== undefined) select.where('seq', '>', filter.afterSeq);
  if (filter.from !== undefined) select.where('at', '>=', filter.from);
  if (filter.to !== undefined) select.where('at', '<=', filter.to);
}

@Injectable(AuditReader)
export class TableAuditReader extends AuditReader {
  /** The connection that holds the events written on `source`; a table trail keeps them on `source` itself. */
  protected driver(trail: TrailConfig, source: string | undefined): OrmDriver {
    return auditConnection(source ?? trail.connection);
  }

  /** Compared with `trail.table` as an exact string, as audit-orm compares table names everywhere: another spelling of the same table counts as another table. */
  protected table(trail: TrailConfig): string {
    return trail.table;
  }

  /** True when the table keeps the events of several source connections apart in a `source` column, as an archive does. */
  protected hasSourceColumn(): boolean {
    return false;
  }

  /** `by` 'at' orders by time, then `seq`: what a merge of several connections by time needs. */
  async list(trail: TrailConfig, filter: AuditFilter, by: 'seq' | 'at' = 'seq'): Promise<readonly StoredAuditEvent[]> {
    if (filter.kinds?.length === 0 || filter.actions?.length === 0) return [];
    const select: Select = this.driver(trail, filter.source).select().from(this.table(trail));
    markScope(select, trail, filter.allScopes);
    if (this.hasSourceColumn()) select.where('source', filter.source ?? trail.connection);
    scope(select, filter);
    span(select, filter);
    for (const column of by === 'at' ? ['at', 'seq'] : ['seq']) {
      if (filter.order === 'desc') select.orderByDescending(column);
      else select.orderBy(column);
    }
    return rowsOf(await select.take(filter.limit)).map(toStored);
  }

  /** Blanks exactly these events, for a shipper whose delivery of them was under way when they were erased. */
  redactEvents(trail: TrailConfig, ids: readonly string[], source?: string): Promise<void> {
    return blankIds(this.driver(trail, source), this.table(trail), ids);
  }

  /** Without a `source`, a table with a source column is redacted for every source. */
  redact(trail: TrailConfig, subject: AuditSubject, source?: string): Promise<number> {
    return this.redactOn(this.driver(trail, source), trail, subject, source);
  }

  /**
   * Without a `source`, a table without a source column is redacted on every connection that holds it, the trail's own
   * first: transactional events sit on the connection of each audited write. Every connection is looked at before
   * anything is blanked. Another connection gets an erasure record where the subject has a row, so running `forget`
   * again writes a record whose write failed the first time. A subclass whose `table()` or `driver()` points elsewhere
   * is redacted where they point only: the erasure records go to the trail's table, not beside the rows it blanks.
   */
  override async *redactEach(trail: TrailConfig, subject: AuditSubject, source?: string): AsyncGenerator<AuditRedaction> {
    if (source !== undefined || !this.walksConnections(trail)) {
      yield* super.redactEach(trail, subject, source);
      return;
    }
    const own = this.driver(trail, undefined);
    const others = await this.otherConnections(trail, own);
    yield { connection: undefined, redacted: await this.redactOn(own, trail, subject) };
    for (const driver of others) {
      const redacted = await this.redactOn(driver, trail, subject);
      if (redacted > 0 || (await this.holds(driver, trail, ofSubject(subject)))) yield { connection: driver.Options.Name, redacted };
    }
  }

  /** Walks the connections as `redactEach` does; another connection gets an erasure record where the person has a row. */
  override async *redactDataSubjectEach(trail: TrailConfig, dataSubject: string, source?: string): AsyncGenerator<AuditRedaction> {
    if (source !== undefined || !this.walksConnections(trail)) {
      yield* super.redactDataSubjectEach(trail, dataSubject, source);
      return;
    }
    const own = this.driver(trail, undefined);
    const others = await this.otherConnections(trail, own);
    yield { connection: undefined, redacted: await this.redactDataSubjectOn(own, trail, dataSubject) };
    for (const driver of others) {
      const redacted = await this.redactDataSubjectOn(driver, trail, dataSubject);
      if (redacted > 0 || (await this.holds(driver, trail, ofDataSubject(dataSubject)))) yield { connection: driver.Options.Name, redacted };
    }
  }

  /** Walks the connections as `redactEach` does; another connection is yielded where it blanked something. */
  override async *redactSubjectsEach(trail: TrailConfig, type: string, ids: readonly string[], source?: string): AsyncGenerator<AuditSubjectsRedaction> {
    if (source !== undefined || !this.walksConnections(trail)) {
      yield* super.redactSubjectsEach(trail, type, ids, source);
      return;
    }
    const own = this.driver(trail, undefined);
    const others = await this.otherConnections(trail, own);
    yield { connection: undefined, redacted: await this.redactSubjectsOn(own, trail, type, ids) };
    for (const driver of others) {
      const redacted = await this.redactSubjectsOn(driver, trail, type, ids);
      if (redacted.size > 0) yield { connection: driver.Options.Name, redacted };
    }
  }

  /**
   * Walks the connections as `redactEach` does: the trail's own (or `filter.source`) first, then every other connection
   * that holds the trail table. A table that no connection has is a configuration error, not a failed read.
   */
  override async *listEach(trail: TrailConfig, filter: AuditFilter): AsyncGenerator<AuditPage> {
    if (filter.source !== undefined || !this.walksConnections(trail)) {
      yield* super.listEach(trail, filter);
      return;
    }
    const own = this.driver(trail, undefined);
    const others = await this.otherConnections(trail, own, 'read');
    if (others.length === 0 && (await this.tableOn(own, trail, 'read')) === 'none') throw new AuditConfigError(`audit: trail ${JSON.stringify(trail.name)} has no table ${this.table(trail)} on any connection, or no right to read it; is it migrated?`);
    yield* super.listEach(trail, filter);
    for (const driver of others) {
      for await (const page of super.listEach(trail, { ...filter, source: driver.Options.Name })) yield page;
    }
  }

  /** Walks the connections as `listEach` does: a sealer seals the trail's table on every connection that holds it. */
  override async *verifyEach(trail: TrailConfig): AsyncGenerator<AuditVerification> {
    if (!this.walksConnections(trail)) {
      yield* super.verifyEach(trail);
      return;
    }
    const own = this.driver(trail, undefined);
    const others = await this.otherConnections(trail, own, 'verify');
    yield { connection: undefined, report: await this.verify(trail) };
    for (const driver of others) yield { connection: driver.Options.Name, report: await this.verify(trail, driver.Options.Name) };
  }

  redactDataSubject(trail: TrailConfig, dataSubject: string, source?: string): Promise<number> {
    return this.redactDataSubjectOn(this.driver(trail, source), trail, dataSubject, source);
  }

  redactSubjects(trail: TrailConfig, type: string, ids: readonly string[], source?: string): Promise<ReadonlyMap<string, number>> {
    return this.redactSubjectsOn(this.driver(trail, source), trail, type, ids, source);
  }

  /** The sources a table with a source column holds events of `filter` under, in the caller's scope, by name. */
  protected async sources(trail: TrailConfig, filter: AuditFilter): Promise<string[]> {
    if (filter.kinds?.length === 0 || filter.actions?.length === 0) return [];
    const select: Select = this.driver(trail, undefined).select().from(this.table(trail)).columns(['source']).distinct();
    markScope(select, trail, filter.allScopes);
    scope(select, filter);
    span(select, filter);
    return rowsOf(await select.orderBy('source')).flatMap((r) => (typeof r.source === 'string' ? [r.source] : []));
  }

  private walksConnections(trail: TrailConfig): boolean {
    return !this.hasSourceColumn() && this.table(trail) === trail.table && this.driver(trail, undefined) === findConnection(trail.connection);
  }

  // Every connection is looked at before anything is blanked or read.
  private async otherConnections(trail: TrailConfig, own: OrmDriver, purpose: WalkPurpose = 'erase'): Promise<OrmDriver[]> {
    const others: OrmDriver[] = [];
    for (const driver of distinctConnections()) {
      if (driver !== own && (await this.tableOn(driver, trail, purpose)) === 'trail') others.push(driver);
    }
    return others;
  }

  private async tableOn(driver: OrmDriver, trail: TrailConfig, purpose: WalkPurpose): ReturnType<typeof trailTableOn> {
    try {
      return await trailTableOn(driver.schema(), this.table(trail));
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      const [what, done] = WALKS[purpose];
      throw new AuditWriteFailed(`audit: ${what} on trail ${JSON.stringify(trail.name)} could not look for table ${this.table(trail)} on connection ${JSON.stringify(driver.Options.Name)}, so nothing was ${done}: ${why}`, err);
    }
  }

  private async holds(driver: OrmDriver, trail: TrailConfig, rows: (this: IWhereBuilder<unknown>) => void): Promise<boolean> {
    const select: Select = driver.select().from(this.table(trail)).columns(['seq']).where(rows);
    select.Context.scopedBy = SCOPE_COLUMN;
    return rowsOf(await select.take(1)).length > 0;
  }

  private async redactDataSubjectOn(driver: OrmDriver, trail: TrailConfig, dataSubject: string, source?: string): Promise<number> {
    const update = driver.update().in(this.table(trail)).update({ data: REDACTED_DATA });
    update.Context.scopedBy = SCOPE_COLUMN;
    if (source !== undefined && this.hasSourceColumn()) update.where('source', source);
    const { RowsAffected } = await update.where(ofDataSubject(dataSubject)).where(exceptErasureRecords).where('data', '<>', REDACTED_DATA);
    return RowsAffected;
  }

  private redactSubjectsOn(driver: OrmDriver, trail: TrailConfig, type: string, ids: readonly string[], source?: string): Promise<ReadonlyMap<string, number>> {
    return blankSubjects(driver, this.table(trail), type, ids, (select) => {
      select.Context.scopedBy = SCOPE_COLUMN;
      if (source !== undefined && this.hasSourceColumn()) select.where('source', source);
    });
  }

  private async redactOn(driver: OrmDriver, trail: TrailConfig, subject: AuditSubject, source?: string): Promise<number> {
    const update = driver.update().in(this.table(trail)).update({ data: REDACTED_DATA });
    update.Context.scopedBy = SCOPE_COLUMN;
    if (source !== undefined && this.hasSourceColumn()) update.where('source', source);
    const { RowsAffected } = await update.where(ofSubject(subject)).where(exceptErasureRecords).where('data', '<>', REDACTED_DATA);
    return RowsAffected;
  }

  /** Without a `source`, a table with a source column is pruned for every source. A sealed table loses whole sealed ranges only, of every source. */
  async prune(trail: TrailConfig, before: Date, source?: string): Promise<number> {
    if (trail.integrity === 'sealed') return pruneSealed(this.driver(trail, source), this.table(trail), before);
    const driver = this.driver(trail, source);
    const table = this.table(trail);
    let deleted = 0;
    // spinajs-orm-ignore ORM102: deliberate batching, one SELECT and one DELETE per DELETE_CHUNK events
    for (;;) {
      const old: Select = driver.select().from(table).columns(['seq']).where('at', '<', before);
      if (source !== undefined && this.hasSourceColumn()) old.where('source', source);
      const seqs = rowsOf(await old.orderBy('seq').take(DELETE_CHUNK)).map((r) => r.seq);
      if (seqs.length === 0) return deleted;
      deleted += (await driver.del().from(table).whereIn('seq', seqs)).RowsAffected;
      if (seqs.length < DELETE_CHUNK) return deleted;
    }
  }

  /** The chain of an archive table spans its sources, so `source` does not narrow it there. */
  async verify(trail: TrailConfig, source?: string, pinned?: AuditPinnedHead): Promise<AuditVerifyReport> {
    return { trail: trail.name, ...(await verifyTable(this.driver(trail, source), this.table(trail), { pinned, retentionDays: trail.retentionDays, clockSkewMs: this.hasSourceColumn() ? ARCHIVE_CLOCK_SKEW_MS : undefined })) };
  }
}
