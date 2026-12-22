import { AUDIT_KINDS, AUDIT_OUTCOMES, AuditConfigError, ERASURE, canonicalJson, payloadHash } from '@spinajs/audit';
import type { AuditEvent, AuditSubject, StoredAuditEvent } from '@spinajs/audit';
import { DI } from '@spinajs/di';
import { Orm, instantFromDb } from '@spinajs/orm';
import type { IWhereBuilder, OrmDriver, SelectQueryBuilder } from '@spinajs/orm';
import { asNonEmptyString, chunk, isPlainObject } from '@spinajs/util';

// Keeps one INSERT of 18 columns (and the one or two a buffer or an archive adds) within the bind-parameter limit of every driver.
const INSERT_CHUNK = 50;
export const ID_CHUNK = 500;

/** What a redacted payload is stored as; `data_hash` keeps the hash of the text it replaced. */
export const REDACTED_DATA = '';

/** The subject type of the erasure record `forgetDataSubject` writes; its `data_subject` names the person. */
export const DATA_SUBJECT_TYPE = 'data_subject';

/** The column in which each event records the scope it was written in (`auditEventColumns`). */
export const SCOPE_COLUMN = 'tenant';

/**
 * Blanks the payload of these events, found by `column`; `data_hash` is kept, as `redact` keeps it, so a seal over these
 * rows still verifies.
 */
async function blank(driver: OrmDriver, table: string, column: 'id' | 'seq', keys: readonly (string | number)[]): Promise<void> {
  // spinajs-orm-ignore ORM102: deliberate batching, one UPDATE per ID_CHUNK keys
  for (const part of chunk(keys, ID_CHUNK)) {
    await driver
      .update()
      .in(table)
      .update({ data: REDACTED_DATA })
      .whereIn(column, part)
      .where('data', '<>', REDACTED_DATA);
  }
}

/** Blanks these events by `id`: an archive indexes it (`<table>_id`); a caller that selected the rows blanks them by `seq` instead. */
export function blankIds(driver: OrmDriver, table: string, ids: readonly string[]): Promise<void> {
  return blank(driver, table, 'id', ids);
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
export function ofSubject(subject: AuditSubject): (this: IWhereBuilder<unknown>) => void {
  return function (this: IWhereBuilder<unknown>) {
    this.whereExactly('subject_type', subject.type).whereExactly('subject_id', subject.id);
  };
}

/** A where clause for the rows about one person, compared byte for byte. */
export function ofDataSubject(dataSubject: string): (this: IWhereBuilder<unknown>) => void {
  return function (this: IWhereBuilder<unknown>) {
    this.whereExactly('data_subject', dataSubject);
  };
}

/**
 * Blanks the events of the listed subjects of one type, erasure records excepted, and returns how many it blanked per
 * id. `narrow` marks the select's scope and adds the table's own conditions (a buffer's `trail`, an archive's `source`).
 */
export async function blankSubjects(driver: OrmDriver, table: string, type: string, ids: readonly string[], narrow: (select: SelectQueryBuilder<unknown>) => void): Promise<ReadonlyMap<string, number>> {
  const redacted = new Map<string, number>();
  // spinajs-orm-ignore ORM102: deliberate batching, one SELECT per ID_CHUNK keys
  for (const part of chunk(ids, ID_CHUNK)) {
    const wanted = new Set(part);
    const select = driver.select().from(table).columns(['seq', 'subject_id']);
    narrow(select);
    select.whereExactly('subject_type', type).whereIn('subject_id', part).where(exceptErasureRecords).where('data', '<>', REDACTED_DATA);
    const seqs: (string | number)[] = [];
    // whereIn and a group by follow the column collation, case-insensitive on MySQL by default: the rows are matched
    // and counted here, byte for byte, and blanked by seq, the primary key. The seqs come from the scoped select, so the
    // UPDATE needs no scope.
    for (const row of rowsOf(await select)) {
      if ((typeof row.seq !== 'number' && typeof row.seq !== 'string') || typeof row.subject_id !== 'string' || !wanted.has(row.subject_id)) continue;
      seqs.push(row.seq);
      redacted.set(row.subject_id, (redacted.get(row.subject_id) ?? 0) + 1);
    }
    await blank(driver, table, 'seq', seqs);
  }
  return redacted;
}

/** A row of a trail table as a select without a model returns it: column names to driver values. */
export type AuditRow = Readonly<Record<string, unknown>>;

const oneOf = <T extends string>(allowed: readonly T[], v: unknown, fallback: T): T => allowed.find((a) => a === v) ?? fallback;

export function findConnection(name: string): OrmDriver | undefined {
  return DI.get(Orm)?.Connections.get(name);
}

/** A connection alias such as `default` named by the driver's own name; an unknown name as is. */
export const driverName = (connection: string): string => findConnection(connection)?.Options.Name ?? connection;

export const positive = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isInteger(v) && v >= 1 ? v : fallback);

export const personKeyOf = (dataSubject: string, tenant: string | undefined): string => JSON.stringify([dataSubject, tenant ?? null]);

export function auditConnection(name: string): OrmDriver {
  const driver = findConnection(name);
  if (!driver) throw new AuditConfigError(`audit: no ORM connection ${JSON.stringify(name)}`);
  return driver;
}

/** The rows a select without a model resolved to. */
export function rowsOf(result: unknown): AuditRow[] {
  return Array.isArray(result) ? result.filter(isPlainObject) : [];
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

/** Inserts in chunks; no statement for an empty list. A caller with columns of its own spreads `storedColumns(event)` into its row. */
export async function insertRows(driver: OrmDriver, table: string, rows: readonly Record<string, unknown>[]): Promise<void> {
  // spinajs-orm-ignore ORM102: deliberate batching, one INSERT per INSERT_CHUNK rows
  for (const part of chunk(rows, INSERT_CHUNK))
    await driver
      .insert()
      .into(table)
      .values(part);
}

function payloadOf(raw: unknown): Readonly<Record<string, unknown>> {
  if (typeof raw !== 'string') return isPlainObject(raw) ? raw : {};
  if (raw === REDACTED_DATA) return {};
  const parsed: unknown = JSON.parse(raw);
  return isPlainObject(parsed) ? parsed : {};
}

/** A redacted row (`data` is REDACTED_DATA) reads back with `redacted: true` and `data` equal to `{}`; every other field is kept. */
export function toStored(row: AuditRow): StoredAuditEvent {
  const type = asNonEmptyString(row.subject_type);
  const id = asNonEmptyString(row.subject_id);
  return {
    seq: Number(row.seq),
    redacted: row.data === REDACTED_DATA,
    id: asNonEmptyString(row.id) ?? '',
    at: instantFromDb(row.at)?.toJSDate() ?? new Date(Number.NaN),
    kind: oneOf(AUDIT_KINDS, row.kind, 'custom'),
    action: asNonEmptyString(row.action) ?? '',
    subject: type !== undefined && id !== undefined ? { type, id } : undefined,
    outcome: oneOf(AUDIT_OUTCOMES, row.outcome, 'ok'),
    actor: asNonEmptyString(row.actor) ?? '',
    onBehalfOf: asNonEmptyString(row.on_behalf_of),
    traceId: asNonEmptyString(row.trace_id),
    origin: asNonEmptyString(row.origin),
    tenant: asNonEmptyString(row.tenant),
    decisionId: asNonEmptyString(row.decision_id),
    idempotencyKey: asNonEmptyString(row.idempotency_key),
    dataSubject: asNonEmptyString(row.data_subject),
    data: payloadOf(row.data),
  };
}
