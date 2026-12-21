import { AUDIT_KINDS, AUDIT_OUTCOMES, AUDIT_WIDTHS, isErasureRecord, trailConfig } from '@spinajs/audit';
import type { AuditEvent, AuditSubject, TrailConfig } from '@spinajs/audit';
import { DI } from '@spinajs/di';
import { InvalidOperation } from '@spinajs/exceptions';
import { instantFromDb } from '@spinajs/orm';
import type { OrmDriver, SelectQueryBuilder } from '@spinajs/orm';
import { QueueService } from '@spinajs/queue';

import { isTableTrail } from '../own-tables.js';
import { DATA_SUBJECT_TYPE, REDACTED_DATA, SCOPE_COLUMN, auditConnection, blankIds, columnText, columnTexts, erasedTenant, erasureRecords, exceptErasureRecords, ofDataSubject, ofSubject, originalRow, rowsOf } from '../rows.js';
import type { AuditRow } from '../rows.js';
import { archiveDriver } from '../ship/archive.js';
import { ArchiveAuditSink } from '../ship/archive-sink.js';
import { OutboxAuditStore } from '../ship/outbox-store.js';
import { AUDIT_OUTBOX_TABLE } from '../ship/table.js';
import { AuditBatchRecorded } from './event.js';
import { checkBatchSignature } from './signing.js';

// What `forget` records; the core has no constant for it.
// A publisher's clock may run ahead of ours, but an event far in the future would escape retention and skew reads by time.
const MAX_AHEAD_MS = 5 * 60 * 1000;
const MALFORMED = 'audit: malformed AuditBatchRecorded message';
const W = AUDIT_WIDTHS;

type Wire = Readonly<Record<string, unknown>>;

class Malformed extends Error {}

const isRecord = (v: unknown): v is Wire => v !== null && typeof v === 'object' && !Array.isArray(v);
const sized = (v: unknown, width: number): v is string => typeof v === 'string' && v.length <= width;

function text(v: unknown, field: string, width: number): string {
  if (!sized(v, width)) throw new Malformed(`${field} is not a string of at most ${width} characters`);
  return v;
}

const optional = (v: unknown, field: string, width: number): string | undefined => (v === undefined ? undefined : text(v, field, width));

function oneOf<T extends string>(allowed: readonly T[], v: unknown, field: string): T {
  const found = allowed.find((a) => a === v);
  if (found === undefined) throw new Malformed(`${field} is not one of ${allowed.join(', ')}`);
  return found;
}

function subjectOf(v: unknown): AuditSubject | undefined {
  if (v === undefined || v === null) return undefined;
  if (isRecord(v) && sized(v.type, W.subject_type) && sized(v.id, W.subject_id)) return { type: v.type, id: v.id };
  throw new Malformed(`subject is not a type of at most ${W.subject_type} and an id of at most ${W.subject_id} characters`);
}

// Exactly the text the sink writes (`toISOString()`), and not far ahead of this clock.
function instantOf(v: unknown): Date {
  const at = new Date(typeof v === 'string' ? v : Number.NaN);
  if (Number.isNaN(at.getTime()) || at.toISOString() !== v) throw new Malformed('at is not the toISOString() text of an instant');
  if (at.getTime() > Date.now() + MAX_AHEAD_MS) throw new Malformed("at is more than 5 minutes ahead of this service's clock");
  return at;
}

function decode(e: Wire): AuditEvent {
  const data = e.data;
  if (!isRecord(data)) throw new Malformed('data is not an object');
  return {
    id: text(e.id, 'id', W.id),
    at: instantOf(e.at),
    kind: oneOf(AUDIT_KINDS, e.kind, 'kind'),
    action: text(e.action, 'action', W.action),
    subject: subjectOf(e.subject),
    outcome: oneOf(AUDIT_OUTCOMES, e.outcome, 'outcome'),
    actor: text(e.actor, 'actor', W.actor),
    onBehalfOf: optional(e.onBehalfOf, 'onBehalfOf', W.on_behalf_of),
    traceId: optional(e.traceId, 'traceId', W.trace_id),
    origin: optional(e.origin, 'origin', W.origin),
    tenant: optional(e.tenant, 'tenant', W.tenant),
    decisionId: optional(e.decisionId, 'decisionId', W.decision_id),
    idempotencyKey: optional(e.idempotencyKey, 'idempotencyKey', W.idempotency_key),
    dataSubject: optional(e.dataSubject, 'dataSubject', W.data_subject),
    data,
  };
}

// A message comes from another process: each event is decoded, not trusted to be a WireAuditEvent, and the message is
// refused whole, naming the first event and field, when a field could not be stored the same way on every dialect.
function fromWire(e: unknown, index: number): AuditEvent {
  const label = isRecord(e) && sized(e.id, W.id) ? `event ${e.id}` : `event #${index}`;
  try {
    if (!isRecord(e)) throw new Malformed('not an object');
    return decode(e);
  } catch (err) {
    if (err instanceof Malformed) throw new InvalidOperation(`${MALFORMED}: ${label}: ${err.message}`);
    throw err;
  }
}

const keyOf = (type: unknown, id: unknown, tenant: string | undefined): string => JSON.stringify([type, id, tenant ?? null]);
const personKeyOf = (dataSubject: string, tenant: string | undefined): string => JSON.stringify([dataSubject, tenant ?? null]);

function erasuresOf(driver: OrmDriver, table: string, subjects: readonly AuditSubject[]): SelectQueryBuilder<unknown> {
  return driver
    .select()
    .from(table)
    .columns(['subject_type', 'subject_id', SCOPE_COLUMN, 'at'])
    .whereIn(
      'subject_type',
      columnTexts(
        driver,
        'subject_type',
        subjects.map((s) => s.type),
      ),
    )
    .whereIn(
      'subject_id',
      columnTexts(
        driver,
        'subject_id',
        subjects.map((s) => s.id),
      ),
    )
    .where(erasureRecords);
}

function personErasuresOf(driver: OrmDriver, table: string, people: readonly string[]): SelectQueryBuilder<unknown> {
  return driver.select().from(table).columns(['data_subject', SCOPE_COLUMN, 'at']).whereExactly('subject_type', DATA_SUBJECT_TYPE).whereIn('data_subject', columnTexts(driver, 'data_subject', people)).where(erasureRecords);
}

const readErasures = async (driver: OrmDriver, select: SelectQueryBuilder<unknown>): Promise<AuditRow[]> => rowsOf(await select).map((row) => originalRow(driver, row));

// This service's own `forget` buffers its erasure record on the trail's connection until its shipper archives it.
async function bufferedErasures(trail: TrailConfig, erasures: (driver: OrmDriver, table: string) => SelectQueryBuilder<unknown>): Promise<AuditRow[]> {
  if (!isTableTrail(trail, OutboxAuditStore)) return [];
  const driver = auditConnection(trail.connection);
  try {
    return await readErasures(driver, erasures(driver, AUDIT_OUTBOX_TABLE).where('trail', trail.name));
  } catch (err) {
    if (await driver.schema().tableExists(AUDIT_OUTBOX_TABLE)) throw err;
    return [];
  }
}

/** The latest erasure `at` of each subject and tenant it covers, in the archive or still in this service's buffer. */
async function erasedAt(trail: TrailConfig, subjects: readonly AuditSubject[]): Promise<Map<string, number>> {
  const latest = new Map<string, number>();
  const archive = archiveDriver(trail);
  const archived = await readErasures(archive, erasuresOf(archive, trail.table, subjects));
  for (const row of [...archived, ...(await bufferedErasures(trail, (driver, table) => erasuresOf(driver, table, subjects)))]) {
    const at = instantFromDb(row.at)?.toMillis() ?? Number.NaN;
    const key = keyOf(row.subject_type, row.subject_id, erasedTenant(row.tenant));
    if (at > (latest.get(key) ?? Number.NEGATIVE_INFINITY)) latest.set(key, at);
  }
  return latest;
}

/**
 * The latest data-subject erasure `at` of each person and tenant it covers, in the archive or still in this service's
 * buffer. whereIn follows the column collation, so the match is made again here, byte for byte.
 */
async function personsErasedAt(trail: TrailConfig, people: readonly string[]): Promise<Map<string, number>> {
  const latest = new Map<string, number>();
  if (people.length === 0) return latest;
  const wanted = new Set(people);
  const archive = archiveDriver(trail);
  const archived = await readErasures(archive, personErasuresOf(archive, trail.table, people));
  for (const row of [...archived, ...(await bufferedErasures(trail, (driver, table) => personErasuresOf(driver, table, people)))]) {
    if (typeof row.data_subject !== 'string' || !wanted.has(row.data_subject)) continue;
    const at = instantFromDb(row.at)?.toMillis() ?? Number.NaN;
    const key = personKeyOf(row.data_subject, erasedTenant(row.tenant));
    if (at > (latest.get(key) ?? Number.NEGATIVE_INFINITY)) latest.set(key, at);
  }
  return latest;
}

/**
 * Blanks what an erasure covers that `forget` or `forgetDataSubject` could not reach: arriving events of a subject or a
 * data subject erased at or after their `at` (they were buffered or in flight when the erasure ran), and, for an arriving
 * erasure, the archived events of its subject or data subject up to its `at` in every source. An erasure recorded inside a tenant covers that tenant's events only, as its `forget`
 * did. Erasure records keep their payload.
 */
async function blankErased(trailName: string, events: readonly AuditEvent[]): Promise<void> {
  const trail = trailConfig(trailName);
  const driver = archiveDriver(trail);
  const arriving = events.filter((e) => !isErasureRecord(e) && (e.subject !== undefined || e.dataSubject !== undefined));
  if (arriving.length > 0) {
    const subjects = arriving.flatMap((e) => (e.subject === undefined ? [] : [e.subject]));
    const latest = subjects.length === 0 ? new Map<string, number>() : await erasedAt(trail, subjects);
    const persons = await personsErasedAt(trail, [...new Set(arriving.flatMap((e) => (e.dataSubject === undefined ? [] : [e.dataSubject])))]);
    const erased = (e: AuditEvent, tenant: string | undefined): number => Math.max(latest.get(keyOf(e.subject?.type, e.subject?.id, tenant)) ?? Number.NEGATIVE_INFINITY, e.dataSubject === undefined ? Number.NEGATIVE_INFINITY : persons.get(personKeyOf(e.dataSubject, tenant)) ?? Number.NEGATIVE_INFINITY);
    const covered = arriving.filter((e) => e.at.getTime() <= Math.max(erased(e, undefined), erased(e, erasedTenant(e.tenant))));
    await blankIds(
      driver,
      trail.table,
      covered.map((e) => e.id),
    );
  }
  // A data-subject erasure record is matched by its `data_subject` column, which on a trail that hashes it holds the same hash as the events'.
  const erasures = events.flatMap((e) => (isErasureRecord(e) && e.subject !== undefined ? [{ rows: e.subject.type === DATA_SUBJECT_TYPE && e.dataSubject !== undefined ? ofDataSubject(driver, e.dataSubject) : ofSubject(driver, e.subject), at: e.at, tenant: erasedTenant(e.tenant) }] : []));
  // spinajs-orm-ignore ORM102: one UPDATE per erasure in the batch, which are rare
  for (const { rows, at, tenant } of erasures) {
    const update = driver.update().in(trail.table).update({ data: REDACTED_DATA });
    if (tenant !== undefined) update.where(SCOPE_COLUMN, columnText(driver, SCOPE_COLUMN, tenant));
    await update.where(rows).where('at', '<=', at).where(exceptErasureRecords).where('data', '<>', REDACTED_DATA);
  }
}

/** Stores one received batch in this application's archive of the trail; safe to call again with the same message. */
export async function archiveAuditBatch(message: AuditBatchRecorded): Promise<void> {
  if (typeof message.Trail !== 'string') throw new InvalidOperation(`${MALFORMED}: Trail is not a string`);
  if (typeof message.Source !== 'string') throw new InvalidOperation(`${MALFORMED}: Source is not a string`);
  const raw: unknown = message.Events;
  if (!Array.isArray(raw)) throw new InvalidOperation(`${MALFORMED}: Events is not an array`);
  checkBatchSignature(message);
  const events = raw.map(fromWire);
  // The sink opens its own transaction: a duplicate a concurrent delivery stored is retried there instead of aborting a transaction of ours.
  await DI.resolve(ArchiveAuditSink).deliver({ trail: message.Trail, source: message.Source, events });
  // After the store: a blanking that fails fails the message, and its redelivery stores nothing twice and blanks again.
  await blankErased(message.Trail, events);
}

/** For the receiving service: subscribes durably and archives every batch. */
export async function consumeAuditBatches(subscriptionId = 'audit-archive'): Promise<void> {
  const queue = await DI.resolve(QueueService);
  await queue.consume(AuditBatchRecorded, archiveAuditBatch, subscriptionId, true);
}
