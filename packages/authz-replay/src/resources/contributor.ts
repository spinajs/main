import { AuthzConfigError } from '@spinajs/authz';
import type { ResourceType } from '@spinajs/authz';
import { StoreUnreadable } from '@spinajs/authz-ir';
import type { CurrentItem, HistoryEdge, ObjectRef, RelationDef, RelationName, ReplayChange, TupleSubjectRef, TypeName } from '@spinajs/authz-ir';
import { classesOf, entryOf } from '@spinajs/authz-orm';
import { DI, Injectable, Singleton } from '@spinajs/di';
import { extractModelDescriptor } from '@spinajs/orm';
import { historyOf } from '@spinajs/orm-history';
import { idText, isPlainObject } from '@spinajs/util';
import { replayLimits } from '@spinajs/replay';

import type { KindLayout, StreamRow } from '../layout.js';
import { AUTHZ_REPLAY_DOMAIN } from '../names.js';
import { RowContributors } from '../tokens.js';
import { columnValue, irRelation, lookupIn, relationColumns } from './columns.js';
import type { ColumnImage, ColumnValue, RelationColumn, Target } from './columns.js';
import { ResourceStreams, applicationOrm, resourceClasses } from './streams.js';
import type { ReadableResource } from './streams.js';

type Source = RelationDef['source'];
type Row = Readonly<Record<string, unknown>>;

interface Column {
  readonly resource: ReadableResource;
  readonly column: RelationColumn;
  /** False: the app's history of the model leaves the column out. */
  readonly recorded: boolean;
}

const NONE: ColumnValue = { target: null };

const streams = (): ResourceStreams => DI.resolve(ResourceStreams);

/** A column replay key names the row; every relation column of the row shares it. */
const keyOf = (entity: string, id: string): string => `${entity}/${id}`;

function rowOf(key: string): StreamRow | undefined {
  const at = key.indexOf('/');
  const entity = key.slice(0, at);
  return at > 0 && streams().ofTable(entity) !== undefined ? { entity, id: key.slice(at + 1) } : undefined;
}

/** Whether a `column` source names a relation column of a registered resource, replayed or not. */
function declared(model: string, column: string): boolean {
  return resourceClasses().some((c) => {
    const entry = typeof c === 'function' && c.name === model ? entryOf(c) : undefined;
    return entry !== undefined && relationColumns(entry).some((r) => r.column === column);
  });
}

function columnOf(model: string, column: string, type: TypeName): Column | undefined {
  const resource = streams()
    .readable()
    .find((r) => r.model.name === model && r.entry.type === type);
  return resource === undefined ? undefined : columnIn(resource, column);
}

function columnIn(resource: ReadableResource, column: string): Column | undefined {
  const recorded = resource.columns.find((c) => c.column === column);
  if (recorded !== undefined) return { resource, column: recorded, recorded: true };
  const unrecorded = resource.unrecorded.find((c) => c.column === column);
  return unrecorded === undefined ? undefined : { resource, column: unrecorded, recorded: false };
}

function refusalOf(type: ResourceType): string | undefined {
  for (const model of classesOf(type)) {
    const entry = entryOf(model);
    if (entry === undefined || relationColumns(entry).length === 0) continue;
    const planned = streams().ofModel(model);
    if (planned === undefined) return `the relation columns of ${type} are not registered for replay in this process: its ORM is not resolved`;
    if (!planned.readable) return planned.reason;
  }
  return undefined;
}

const notRecorded = (c: Column): ColumnImage => ({ entity: c.resource.table, column: c.column.column, unreadable: `${c.column.column} of ${c.resource.model.name} is not recorded by its history (excluded or masked)` });

const imageOf = (entity: string, column: string, v: ColumnValue): ColumnImage => ('unreadable' in v ? { entity, column, unreadable: v.unreadable } : { entity, column, target: v.target });

const valueIn = (r: ReadableResource, c: RelationColumn, row: unknown): ColumnValue => (isPlainObject(row) ? columnValue(r.model, c, row) : { unreadable: 'the change holds no row image (a forgotten row)' });

/** The column before and after a change: an insert had no row, a delete leaves none. */
function sides(r: ReadableResource, c: RelationColumn, change: ReplayChange): readonly [ColumnValue, ColumnValue] {
  return [change.op === 'add' ? NONE : valueIn(r, c, change.before), change.op === 'remove' ? NONE : valueIn(r, c, change.payload)];
}

const sameTarget = (a: Target | null, b: Target | null): boolean => (a === null || b === null ? a === b : a.type === b.type && a.id === b.id);

// Both sides unreadable, so stateAt reads neither the state before nor the state after the change as known.
function unknownChange(change: ReplayChange, entity: string, column: string, reason: string): ReplayChange {
  const image: ColumnImage = { entity, column, unreadable: reason };
  return { ...change, op: 'put', payload: image, before: image };
}

function keyText(r: ReadableResource, id: string): string | undefined {
  const v = lookupIn(r.model, r.entry.idColumn, id);
  return typeof v === 'string' || typeof v === 'number' ? String(v) : undefined;
}

/**
 * Rebuilds the relation columns of `@AccessResource` rows (`@Parent`, `@Owner`, `@Relation`; kind `column`) at a
 * decision's instant from their row history. Current rows are read through orm-history, so they are encoded as the
 * events are. A read takes only its own column from the changes of its row; `parent` over several `@Parent` columns
 * (`ancestor via 'orm'`) is read as their union.
 */
@Singleton()
@Injectable(RowContributors)
export class ResourceColumnContributor extends RowContributors {
  readonly kind = 'column' as const;

  readonly layout: KindLayout = {
    kind: 'column',
    entities: () =>
      streams()
        .readable()
        .map((r) => r.table),
    keyOf,
    rowOf,
    coverageOf: (type) =>
      streams()
        .readable()
        .filter((r) => type === undefined || r.entry.type === type)
        .map((r) => r.table),
  };

  serves(source: Source): boolean {
    return (source.kind === 'column' && declared(source.model, source.column)) || (source.kind === 'ancestor' && source.via === 'orm');
  }

  coverageType(object: ObjectRef): ResourceType {
    return object.type;
  }

  parts(type: TypeName, _relation: RelationName, source: Source): RelationName[] | undefined {
    if (source.kind !== 'ancestor') return undefined;
    const parts = classesOf(type).flatMap((m) => {
      const parents = entryOf(m)?.parents ?? [];
      return parents.length > 1 ? parents.map((p) => `parent_${p.column}`) : [];
    });
    // None when the IR was compiled while a model of the type had several: the read is then a gap.
    return [...new Set(parts)];
  }

  async coverageGap(type: ResourceType | undefined): Promise<string | undefined> {
    if (type === undefined) return undefined;
    // Before the first current read: a model registered since the last sync is planned, the app's models probed.
    const fresh = streams().sync();
    // A process that only reads (spinajs authz:replay boots a migration tool's Orm) never saw the writes it would vouch for.
    await streams().settle(applicationOrm() ? fresh : []);
    return refusalOf(type);
  }

  async current(object: ObjectRef, _relation: RelationName, source: Source): Promise<CurrentItem<TupleSubjectRef>[]> {
    const c = source.kind === 'column' ? columnOf(source.model, source.column, object.type) : undefined;
    const id = c === undefined ? undefined : keyText(c.resource, object.id);
    if (c === undefined || id === undefined) return [];
    const placeholder = { type: c.column.type ?? '', id: '' };
    if (!c.recorded) return [{ key: keyOf(c.resource.table, id), image: notRecorded(c), subject: placeholder }];
    const items = this.items(c, await historyOf(c.resource.model).current([id]), () => true, (image) => ('target' in image && image.target !== null ? image.target : placeholder));
    // The key is known without a row: a row deleted since T is then checked against its history, where a read of current
    // rows alone could not even name the key. Its subject is never read while it is absent.
    return items.length > 0 ? items : [{ key: keyOf(c.resource.table, id), image: undefined, subject: placeholder }];
  }

  async currentReverse(subject: TupleSubjectRef, _relation: RelationName, objectType: TypeName, source: Source): Promise<CurrentItem<ObjectRef>[]> {
    const c = source.kind === 'column' ? columnOf(source.model, source.column, objectType) : undefined;
    if (c === undefined) return [];
    // `*` is no row: the read is a gap whatever the rows hold, since the column cannot be told for any of them.
    if (!c.recorded) return [{ key: keyOf(c.resource.table, '*'), image: notRecorded(c), subject: { type: objectType, id: '*' } }];
    const ids = await this.idsHolding(c, subject.id);
    if (ids.length === 0) return [];
    // Past the budget every row is kept, so the source refuses the read: filtered first, rows of another type would hide the cut.
    const cut = ids.length > replayLimits(AUTHZ_REPLAY_DOMAIN).maxKeys;
    const holds = (image: ColumnImage): boolean => cut || 'unreadable' in image || (image.target !== null && image.target.type === subject.type && image.target.id === subject.id);
    return this.items(c, await historyOf(c.resource.model).current(ids), holds, (_image, object) => object);
  }

  edges(change: ReplayChange): HistoryEdge[] {
    const row = rowOf(change.key);
    const r = row === undefined ? undefined : streams().ofTable(row.entity);
    if (row === undefined || r === undefined) throw new StoreUnreadable(`${change.key}: no @AccessResource model is replayed from this row`);
    const object = { type: r.entry.type, id: row.id };
    return r.columns.flatMap((c) => {
      const [from, to] = sides(r, c, change);
      if ('unreadable' in from) throw new StoreUnreadable(`${change.key}: ${from.unreadable}`);
      if ('unreadable' in to) throw new StoreUnreadable(`${change.key}: ${to.unreadable}`);
      if (sameTarget(from.target, to.target)) return [];
      return [from.target, to.target].flatMap((t) => (t === null ? [] : [{ key: change.key, object, relation: irRelation(r.entry, c), subject: t }]));
    });
  }

  /**
   * The change as one column's image. Every change of the row is one of each of its columns, also when it leaves the
   * column alone: the column is then compared with what the row's events say it held, so a write past the history shows.
   */
  project(change: ReplayChange, source: Source): ReplayChange | undefined {
    const r = streams().ofTable(rowOf(change.key)?.entity ?? '');
    const c = source.kind === 'column' && r !== undefined && r.model.name === source.model ? columnIn(r, source.column) : undefined;
    if (c === undefined || !c.recorded) return undefined;
    const entity = c.resource.table;
    const column = c.column.column;
    const [from, to] = sides(c.resource, c.column, change);
    if ('unreadable' in from) return unknownChange(change, entity, column, from.unreadable);
    if ('unreadable' in to) return unknownChange(change, entity, column, to.unreadable);
    if (change.op === 'add') return { ...change, payload: imageOf(entity, column, to), before: null };
    const before = imageOf(entity, column, from);
    return { ...change, payload: change.op === 'remove' ? before : imageOf(entity, column, to), before };
  }

  subjectAt(image: unknown): TupleSubjectRef | undefined {
    if (isPlainObject(image) && typeof image.unreadable === 'string') throw new StoreUnreadable(image.unreadable);
    const target = isPlainObject(image) ? image.target : undefined;
    // The row held no target in this column.
    if (target === null) return undefined;
    if (isPlainObject(target) && typeof target.type === 'string' && typeof target.id === 'string') return { type: target.type, id: target.id };
    throw new StoreUnreadable('the image is not a relation column of a resource');
  }

  private items<S>(c: Column, rows: ReadonlyMap<string, Row>, keep: (image: ColumnImage) => boolean, subject: (image: ColumnImage, object: ObjectRef) => S): CurrentItem<S>[] {
    const { table, entry, model } = c.resource;
    const out: CurrentItem<S>[] = [];
    for (const [id, row] of rows) {
      const image = imageOf(table, c.column.column, columnValue(model, c.column, row));
      if (keep(image)) out.push({ key: keyOf(table, id), image, subject: subject(image, { type: entry.type, id }) });
    }
    return out;
  }

  // History reads rows by key, so the rows holding the subject are found by their column first, raw as authz-orm reads
  // them: soft-deleted and archived rows count, and no access middleware scopes the read.
  private async idsHolding(c: Column, id: string): Promise<string[]> {
    const { model, entry, table } = c.resource;
    const driver = extractModelDescriptor(model)?.Driver;
    if (!driver) throw new AuthzConfigError(`authz-replay: ${model.name} has no ORM connection yet (is the ORM booted?)`);
    const value = lookupIn(model, c.column.column, id);
    if (value === undefined) return [];
    // One row past the key budget is enough for the replay to stop on it.
    const limit = replayLimits(AUTHZ_REPLAY_DOMAIN).maxKeys + 1;
    const rows: unknown = await driver.select().from(table).columns([entry.idColumn]).where(c.column.column, value).take(limit);
    if (!Array.isArray(rows)) return [];
    return rows.flatMap((r: unknown) => {
      const key = isPlainObject(r) ? idText(r[entry.idColumn]) : undefined;
      return key === undefined ? [] : [key];
    });
  }
}
