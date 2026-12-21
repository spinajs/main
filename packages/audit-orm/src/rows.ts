import { AUDIT_KINDS, AUDIT_OUTCOMES, AUDIT_WIDTHS, AuditConfigError, ERASURE, canonicalJson, payloadHash } from '@spinajs/audit';
import type { AuditEvent, AuditSubject, StoredAuditEvent } from '@spinajs/audit';
import { DI } from '@spinajs/di';
import { Orm, instantFromDb, originalText, storedText } from '@spinajs/orm';
import type { IWhereBuilder, OrmDriver, SelectQueryBuilder } from '@spinajs/orm';

// Keeps one INSERT of 18 columns (and the one or two a buffer or an archive adds) within the bind-parameter limit of every driver.
export const INSERT_CHUNK = 50;
export const ID_CHUNK = 500;

/** What a redacted payload is stored as; `data_hash` keeps the hash of the text it replaced. */
export const REDACTED_DATA = '';

/** The subject type of the erasure record `forgetDataSubject` writes; its `data_subject` names the person. */
export const DATA_SUBJECT_TYPE = 'data_subject';

/** The column in which each event records the scope it was written in (`auditEventColumns`). */
export const SCOPE_COLUMN = 'tenant';

const WIDTHS: Readonly<Record<string, number>> = AUDIT_WIDTHS;
// The context of an event, which the core cuts to its column. It refuses the other texts when they are too long, so an
// event is never filed under a part of its subject.
const CUT: ReadonlySet<string> = new Set(['actor', 'on_behalf_of', 'trace_id', 'origin', 'tenant', 'decision_id', 'idempotency_key']);

/** What `column` of a trail table holds for `text` (`storedText`); a lookup binds the same. */
export function columnText(driver: OrmDriver, column: string, text: string): string {
  const stored = storedText(driver, text);
  return stored !== text && CUT.has(column) ? stored.slice(0, WIDTHS[column]) : stored;
}

export const columnTexts = (driver: OrmDriver, column: string, texts: Iterable<string>): string[] => [...new Set(texts)].map((t) => columnText(driver, column, t));

const mapTexts = (row: AuditRow, map: (column: string, text: string) => string): AuditRow => Object.fromEntries(Object.entries(row).map(([column, v]) => [column, typeof v === 'string' ? map(column, v) : v]));

/** Whether a text of `event` that must be kept whole is, in its stored form, longer than its column. */
export function overflows(driver: OrmDriver, event: AuditEvent): boolean {
  const texts = { id: event.id, action: event.action, subject_type: event.subject?.type, subject_id: event.subject?.id, data_subject: event.dataSubject };
  return Object.entries(texts).some(([column, text]) => text !== undefined && columnText(driver, column, text) !== text && Array.from(columnText(driver, column, text)).length > WIDTHS[column]);
}

/**
 * Blanks the payload of these events, found by `column`; `data_hash` is kept, as `redact` keeps it, so a seal over these
 * rows still verifies.
 */
async function blank(driver: OrmDriver, table: string, column: 'id' | 'seq', keys: readonly (string | number)[]): Promise<void> {
  // spinajs-orm-ignore ORM102: deliberate batching, one UPDATE per ID_CHUNK keys
  for (let i = 0; i < keys.length; i += ID_CHUNK) {
    await driver
      .update()
      .in(table)
      .update({ data: REDACTED_DATA })
      .whereIn(column, keys.slice(i, i + ID_CHUNK))
      .where('data', '<>', REDACTED_DATA);
  }
}

/** Blanks these events by `id`: an archive indexes it (`<table>_id`); a caller that selected the rows blanks them by `seq` instead. */
export function blankIds(driver: OrmDriver, table: string, ids: readonly string[]): Promise<void> {
  return blank(driver, table, 'id', columnTexts(driver, 'id', ids));
}

/** A where clause for erasure records. */
export function erasureRecords(this: IWhereBuilder<unknown>): void {
  this.where('kind', ERASURE.kind);
  this.where('action', ERASURE.action);
}

/** A where clause for every row but erasure records; `kind` and `action` are never null. */
export function exceptErasureRecords(this: IWhereBuilder<unknown>): void {
  this.where('kind', '<>', ERASURE.kind);
  this.orWhere('action', '<>', ERASURE.action);
}

/** The tenant whose events an erasure record covers; none (every tenant's) when `forget` ran with no scope or across tenants (`'*'`, as AmbientAuditContext stamps it). */
export const erasedTenant = (tenant: unknown): string | undefined => (typeof tenant === 'string' && tenant !== '' && tenant !== '*' ? tenant : undefined);

/** A where clause for the rows of `subject`, its type and id compared byte for byte. */
export function ofSubject(driver: OrmDriver, subject: AuditSubject): (this: IWhereBuilder<unknown>) => void {
  return function (this: IWhereBuilder<unknown>) {
    this.whereExactly('subject_type', columnText(driver, 'subject_type', subject.type)).whereExactly('subject_id', columnText(driver, 'subject_id', subject.id));
  };
}

/** A where clause for the rows about one person, compared byte for byte. */
export function ofDataSubject(driver: OrmDriver, dataSubject: string): (this: IWhereBuilder<unknown>) => void {
  return function (this: IWhereBuilder<unknown>) {
    this.whereExactly('data_subject', columnText(driver, 'data_subject', dataSubject));
  };
}

/**
 * Blanks the events of the listed subjects of one type, erasure records excepted, and returns how many it blanked per
 * id. `narrow` marks the select's scope and adds the table's own conditions (a buffer's `trail`, an archive's `source`).
 */
export async function blankSubjects(driver: OrmDriver, table: string, type: string, ids: readonly string[], narrow: (select: SelectQueryBuilder<unknown>) => void): Promise<ReadonlyMap<string, number>> {
  const redacted = new Map<string, number>();
  // spinajs-orm-ignore ORM102: deliberate batching, one SELECT per ID_CHUNK keys
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const chunk = ids.slice(i, i + ID_CHUNK);
    const wanted = new Map(chunk.map((id) => [columnText(driver, 'subject_id', id), id]));
    const select = driver.select().from(table).columns(['seq', 'subject_id']);
    narrow(select);
    select
      .whereExactly('subject_type', columnText(driver, 'subject_type', type))
      .whereIn('subject_id', [...wanted.keys()])
      .where(exceptErasureRecords)
      .where('data', '<>', REDACTED_DATA);
    const seqs: (string | number)[] = [];
    // whereIn and a group by follow the column collation, case-insensitive on MySQL by default: the rows are matched
    // and counted here, byte for byte, and blanked by seq, the primary key. The seqs come from the scoped select, so the
    // UPDATE needs no scope.
    for (const row of rowsOf(await select)) {
      const id = typeof row.subject_id === 'string' ? wanted.get(row.subject_id) : undefined;
      if ((typeof row.seq !== 'number' && typeof row.seq !== 'string') || id === undefined) continue;
      seqs.push(row.seq);
      redacted.set(id, (redacted.get(id) ?? 0) + 1);
    }
    await blank(driver, table, 'seq', seqs);
  }
  return redacted;
}

/** A row of a trail table as a select without a model returns it: column names to driver values. */
export type AuditRow = Readonly<Record<string, unknown>>;

const isRow = (v: unknown): v is AuditRow => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const oneOf = <T extends string>(allowed: readonly T[], v: unknown, fallback: T): T => allowed.find((a) => a === v) ?? fallback;

export function findConnection(name: string): OrmDriver | undefined {
  return DI.get(Orm)?.Connections.get(name);
}

export function auditConnection(name: string): OrmDriver {
  const driver = findConnection(name);
  if (!driver) throw new AuditConfigError(`audit: no ORM connection ${JSON.stringify(name)}`);
  return driver;
}

/** The rows a select without a model resolved to. */
export function rowsOf(result: unknown): AuditRow[] {
  return Array.isArray(result) ? result.filter(isRow) : [];
}

/** The event columns of one event, `id` to `data_hash`: the payload as canonical JSON and its hash. */
export function storedColumns(event: AuditEvent): Record<string, unknown> {
  return {
    id: event.id,
    at: event.at,
    kind: event.kind,
    action: event.action,
    subject_type: event.subject?.type ?? null,
    subject_id: event.subject?.id ?? null,
    outcome: event.outcome,
    actor: event.actor,
    on_behalf_of: event.onBehalfOf ?? null,
    trace_id: event.traceId ?? null,
    origin: event.origin ?? null,
    tenant: event.tenant ?? null,
    decision_id: event.decisionId ?? null,
    idempotency_key: event.idempotencyKey ?? null,
    data_subject: event.dataSubject ?? null,
    data: canonicalJson(event.data),
    data_hash: payloadHash(event.data),
  };
}

/** Inserts in chunks, each text in the form the database can store (`storedText`); no statement for an empty list. A caller with columns of its own spreads `storedColumns(event)` into its row. */
export async function insertRows(driver: OrmDriver, table: string, rows: readonly Record<string, unknown>[]): Promise<void> {
  // spinajs-orm-ignore ORM102: deliberate batching, one INSERT per INSERT_CHUNK rows
  for (let i = 0; i < rows.length; i += INSERT_CHUNK)
    await driver
      .insert()
      .into(table)
      .values(rows.slice(i, i + INSERT_CHUNK).map((row) => mapTexts(row, (column, text) => columnText(driver, column, text))));
}

function payloadOf(raw: unknown): Readonly<Record<string, unknown>> {
  if (typeof raw !== 'string') return isRow(raw) ? raw : {};
  if (raw === REDACTED_DATA) return {};
  const parsed: unknown = JSON.parse(raw);
  return isRow(parsed) ? parsed : {};
}

/** The row of a trail table on `driver` with the texts its events were written with. */
export const originalRow = (driver: OrmDriver, row: AuditRow): AuditRow => mapTexts(row, (_column, text) => originalText(driver, text));

/** The event of a row of a trail table on `driver`, as it was written. */
export const eventOf = (driver: OrmDriver, row: AuditRow): StoredAuditEvent => toStored(originalRow(driver, row));

/**
 * The event of a row with the texts the row holds: what a seal covers, so rows sealed before a text was escaped still
 * verify. `eventOf` gives the texts the event was written with. A redacted row (`data` is REDACTED_DATA) reads back with `redacted: true` and `data` equal to `{}`; every other field is kept.
 */
export function toStored(row: AuditRow): StoredAuditEvent {
  const type = text(row.subject_type);
  const id = text(row.subject_id);
  return {
    seq: Number(row.seq),
    redacted: row.data === REDACTED_DATA,
    id: text(row.id) ?? '',
    at: instantFromDb(row.at)?.toJSDate() ?? new Date(Number.NaN),
    kind: oneOf(AUDIT_KINDS, row.kind, 'custom'),
    action: text(row.action) ?? '',
    subject: type !== undefined && id !== undefined ? { type, id } : undefined,
    outcome: oneOf(AUDIT_OUTCOMES, row.outcome, 'ok'),
    actor: text(row.actor) ?? '',
    onBehalfOf: text(row.on_behalf_of),
    traceId: text(row.trace_id),
    origin: text(row.origin),
    tenant: text(row.tenant),
    decisionId: text(row.decision_id),
    idempotencyKey: text(row.idempotency_key),
    dataSubject: text(row.data_subject),
    data: payloadOf(row.data),
  };
}
