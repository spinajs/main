import { AuditConfigError, auditStore, listAudit, trailConfig } from '@spinajs/audit';
import type { AuditFilter, AuditQuery, StoredAuditEvent, TrailConfig } from '@spinajs/audit';
import type { Constructor } from '@spinajs/di';
import { extendModel, extractModelDescriptor, unextendModel } from '@spinajs/orm';
import type { ModelBase, ModelBaseClass, ModelMembers } from '@spinajs/orm';

import { auditConnection, findConnection } from './rows.js';
import { TableAuditReader } from './table-reader.js';

/** What `Model.audit(trail?)` returns on a model marked `@Auditable()`, and `auditOf(Model, trail?)` on any model. */
export interface ModelAudit {
  /** What was recorded about one row, oldest first. */
  of(id: string | number | bigint, query?: AuditQuery): Promise<readonly StoredAuditEvent[]>;
  /** What was recorded about the rows of this model after `seq`. */
  since(seq: number, query?: AuditQuery): Promise<readonly StoredAuditEvent[]>;
}

/** What `row.audit(trail?)` and `auditOf(row, trail?)` return. */
export interface RowAudit {
  /** What was recorded about this row, oldest first. */
  entries(query?: AuditQuery): Promise<readonly StoredAuditEvent[]>;
}

/** The static member a model marked with `@Auditable()` declares: `declare static audit: AuditableModel['audit'];` */
export interface AuditableModel {
  audit(trail?: string): ModelAudit;
}

/** The interface its rows take: `export interface Invoice extends AuditableRow {}` above the class. */
export interface AuditableRow {
  audit(trail?: string): RowAudit;
}

interface Named {
  readonly name: string;
}

type By = Pick<AuditFilter, 'subject' | 'subjectType'>;

// The limit rule of listAudit in @spinajs/audit, which does not export it: keep the two alike.
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 1000;

/** The subject type of a model's rows: its table name. */
export function auditSubjectType(model: Named): string {
  const table = extractModelDescriptor(model)?.TableName;
  if (!table) throw new AuditConfigError(`audit: ${model.name} is not an ORM model with a table`);
  return table;
}

const roundedInteger = (n: number): boolean => Number.isInteger(n) && !Number.isSafeInteger(n);

function keyPart(part: unknown): string | undefined {
  if (typeof part === 'string') return part;
  // An integer outside the safe range may be a rounded key (node-sqlite3, mysql2 by default): it would name another row.
  if (typeof part === 'number') return Number.isFinite(part) && !roundedInteger(part) ? String(part) : undefined;
  if (typeof part === 'bigint') return part.toString();
  if (ArrayBuffer.isView(part)) return Buffer.from(part.buffer, part.byteOffset, part.byteLength).toString('hex');
  return undefined;
}

/**
 * The subject id of a row's key, the same on the write side and the read side: a string as is, a number or bigint in
 * decimal, a Buffer or typed array as lowercase hex; a composite key (an array in key order) as its parts by the same rule,
 * each with `%` and `:` escaped as `%25` and `%3A`, joined with `:`. Undefined when a part is missing or cannot be written.
 */
export function auditSubjectId(key: unknown): string | undefined {
  if (!Array.isArray(key)) return keyPart(key);
  const parts: readonly unknown[] = key;
  const ids = parts.map(keyPart);
  if (ids.length === 0 || ids.some((id) => id === undefined)) return undefined;
  return ids.map((id) => (id ?? '').replace(/%/g, '%25').replace(/:/g, '%3A')).join(':');
}

function missingKey(key: unknown): boolean {
  if (!Array.isArray(key)) return key === null || key === undefined;
  const parts: readonly unknown[] = key;
  return parts.length === 0 || parts.some((part) => part === null || part === undefined);
}

// Aliases such as `default` name the same driver as its own name.
const driverName = (connection: string): string => findConnection(connection)?.Options.Name ?? connection;

async function holdsTable(trail: TrailConfig, connection: string): Promise<boolean> {
  // An archive keeps every source in one table on its own connection; a source that wrote nothing reads as empty.
  if (trail.archiveConnection !== undefined) return true;
  // A missing table answers null; an unreachable connection throws, so the read fails instead of coming back partial.
  const columns: unknown = await auditConnection(connection).schema().tableInfo(trail.table);
  return Array.isArray(columns) && columns.length > 0;
}

async function listOne(trail: TrailConfig, operation: string, by: By, query: AuditQuery, source: string): Promise<readonly StoredAuditEvent[]> {
  if (!(await holdsTable(trail, source))) return [];
  const reader = await (await auditStore(trail)).reader(trail);
  // Each connection in time order, so the cut after the merge is right; another reader is merged in the seq order it answers.
  if (reader instanceof TableAuditReader) return reader.list(trail, { ...query, ...by, source, order: query.order === 'desc' ? 'desc' : 'asc', limit: query.limit ?? DEFAULT_LIMIT }, 'at');
  return listAudit(trail, operation, by, { ...query, source });
}

/** Transactional events sit on the model's connection, confirmed and deferred ones on the trail's: both are read and merged by time. */
async function listBoth(trail: TrailConfig, operation: string, by: By, query: AuditQuery, connections: readonly string[]): Promise<readonly StoredAuditEvent[]> {
  if ((query.afterSeq ?? 0) > 0 || query.beforeSeq !== undefined) {
    throw new AuditConfigError(`audit: ${query.beforeSeq !== undefined ? 'beforeSeq' : 'afterSeq'} is a position on one connection, and ${operation} reads trail ${JSON.stringify(trail.name)} on ${connections.map((c) => JSON.stringify(c)).join(' and ')}; pass query.source to page one of them`);
  }
  const limit = query.limit ?? DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new AuditConfigError(`audit: limit must be an integer from 1 to ${MAX_LIMIT}`);
  const lists = await Promise.all(connections.map(async (source) => (await listOne(trail, operation, by, query, source)).map((event) => ({ event, source }))));
  const direction = query.order === 'desc' ? -1 : 1;
  const merged = lists.flat().sort((a, b) => direction * (a.event.at.getTime() - b.event.at.getTime() || a.source.localeCompare(b.source) || a.event.seq - b.event.seq));
  return merged.slice(0, limit).map((m) => m.event);
}

function modelAudit(model: Named, trail: string | undefined): ModelAudit {
  const config = trailConfig(trail);
  const type = auditSubjectType(model);
  const modelConnection = extractModelDescriptor(model)?.Driver?.Options.Name;
  const read = (operation: string, by: By, query: AuditQuery = {}): Promise<readonly StoredAuditEvent[]> => {
    if (query.source !== undefined || modelConnection === undefined) return listAudit(config, operation, by, { ...query, source: query.source ?? modelConnection });
    const own = driverName(modelConnection);
    const trails = driverName(config.connection);
    if (own === trails) return listAudit(config, operation, by, { ...query, source: own });
    return listBoth(config, operation, by, query, [own, trails]);
  };
  return {
    of: (id, query) => {
      if (typeof id === 'number' && roundedInteger(id)) {
        return Promise.reject(new AuditConfigError(`audit: Model.audit().of() got ${String(id)}, a number outside the safe integer range that may have been rounded; pass the key as a string or a bigint`));
      }
      return read('Model.audit().of', { subject: { type, id: auditSubjectId(id) ?? String(id) } }, query);
    },
    since: (seq, query) => read('Model.audit().since', { subjectType: type }, { ...query, afterSeq: Math.max(seq, query?.afterSeq ?? seq) }),
  };
}

function rowAudit(row: ModelBase, trail: string | undefined): RowAudit {
  const model: Named = row.constructor;
  const key: unknown = row.PrimaryKeyValue;
  if (missingKey(key)) throw new AuditConfigError(`audit: this ${model.name} has no single primary key value yet, so no event can be about it; save it first`);
  const id = auditSubjectId(key);
  const rounded = typeof key === 'number' && roundedInteger(key);
  if (id === undefined) throw new AuditConfigError(rounded
    ? `audit: the primary key of this ${model.name} is ${String(key)}, a number outside the safe integer range that may have been rounded; read the key as a string or a bigint`
    : `audit: the primary key of this ${model.name} cannot be written as an audit subject id; a key part must be a string, number, bigint, Buffer or typed array`);
  const all = modelAudit(model, trail);
  return { entries: (query) => all.of(id, query) };
}

/** The audit events about a model's rows, or about one row; works for every model, marked or not. */
export function auditOf(model: ModelBaseClass, trail?: string): ModelAudit;
export function auditOf(row: ModelBase, trail?: string): RowAudit;
export function auditOf(target: ModelBaseClass | ModelBase, trail?: string): ModelAudit | RowAudit {
  return typeof target === 'function' ? modelAudit(target, trail) : rowAudit(target, trail);
}

const MEMBERS: ModelMembers = {
  onModel(this: Constructor<ModelBase>, trail?: string): ModelAudit {
    return auditOf(this, trail);
  },
  onRow(this: ModelBase, trail?: string): RowAudit {
    return auditOf(this, trail);
  },
};

/**
 * Gives a model `audit()`; for a model of another package, whose class cannot carry `@Auditable()`. The member is not typed then; typed code reads the model through `auditOf`.
 * `false` takes the mark back: it removes the `audit()` the mark installed on this class; a member a subclass inherits from a marked base stays, and keeps reading the subclass's events.
 */
export function registerAuditable(model: ModelBaseClass, mark?: false): void {
  if (mark === false) unextendModel(model, 'audit');
  else extendModel(model, 'audit', MEMBERS);
}

/** Takes the mark back; needs no typing declarations. */
export function Auditable(mark: false): (target: ModelBaseClass) => void;
/** `Model.audit(trail?)` and `row.audit(trail?)` on this model. The class declares the typing; the signature refuses one that does not. */
export function Auditable(): <M extends ModelBaseClass<ModelBase & AuditableRow> & AuditableModel>(target: M) => void;
export function Auditable(mark?: false) {
  return (target: ModelBaseClass): void => registerAuditable(target, mark);
}
