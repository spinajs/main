import type { Constructor } from '@spinajs/di';
import { InvalidArgument } from '@spinajs/exceptions';

import { PrivacyConfigError } from './errors.js';
import { SelectQueryBuilder, createQuery, extractModelDescriptor } from '@spinajs/orm';
import { idText } from '@spinajs/util';
import type { IModelDescriptor, ModelBase, Orm, OrmDriver } from '@spinajs/orm';

import type { GraphEdge } from './graph.js';
import type { PlanStep } from './plan.js';

export type Row = Readonly<Record<string, unknown>>;

/** A key value as text; a key without text of its own (the bytes of a `@Uuid()` key) by its hex. */
export function keyText(value: unknown): string {
  return idText(value) ?? (Buffer.isBuffer(value) ? `b:${value.toString('hex')}` : JSON.stringify(value));
}

/** Distinct non-null values, by key text. */
export function distinct(values: readonly unknown[]): unknown[] {
  return [...new Map(values.filter((v) => v !== null && v !== undefined).map((v) => [keyText(v), v])).values()];
}

export const valueOf = (row: Row, column: string): unknown => Reflect.get(row, column);

/**
 * Reads rows of the ORM's models by model id with their model builders, so the query middlewares of the app (tenant
 * confinement among them) apply. Callers run it inside `captureReadScope().run()`.
 */
export class ModelRows {
  private readonly byId = new Map<string, { readonly model: Constructor<ModelBase>; readonly descriptor: IModelDescriptor }>();

  constructor(
    orm: Orm,
    private readonly chunk: number,
  ) {
    for (const { type } of orm.Models) {
      const descriptor = extractModelDescriptor(type);
      if (descriptor) this.byId.set(descriptor.Name, { model: type, descriptor });
    }
  }

  private entry(id: string): { readonly model: Constructor<ModelBase>; readonly descriptor: IModelDescriptor } {
    const entry = this.byId.get(id);
    if (!entry) throw new InvalidArgument(`privacy: ${id} is no model the ORM loaded`);
    return entry;
  }

  public model(id: string): Constructor<ModelBase> {
    return this.entry(id).model;
  }

  /** The connection the model's builders run on. */
  public driver(id: string): OrmDriver {
    return createQuery(this.entry(id).model, SelectQueryBuilder).query.Driver;
  }

  public chunks<T>(values: readonly T[]): T[][] {
    const out: T[][] = [];
    for (let at = 0; at < values.length; at += this.chunk) out.push(values.slice(at, at + this.chunk));
    return out;
  }

  /** The loaded models that have a descriptor. */
  public models(): Constructor<ModelBase>[] {
    return [...this.byId.values()].map((e) => e.model);
  }

  public descriptor(id: string): IModelDescriptor {
    return this.entry(id).descriptor;
  }

  /** Rows are read and written by one key column: a part of a composite key would also name other people's rows. */
  public pk(id: string): string {
    const keys = this.descriptor(id).PrimaryKey;
    if (keys.length !== 1) throw new PrivacyConfigError(`privacy: ${id} has ${keys.length === 0 ? 'no primary key' : `a composite primary key (${keys.join(', ')})`}; export and erasure need a single-column key on every model they read`);
    return keys[0];
  }

  /** A row key as the model holds it, the text history stores: a `@Uuid()` key by its text, not its bytes. */
  public keyTextOf(id: string, value: unknown): string {
    const pk = this.pk(id);
    return idText(valueOf(this.readable(id, { [pk]: value }), pk)) ?? keyText(value);
  }

  /** A raw row with its bytes readable: a column with a converter (a `@Uuid()` key) as the model holds it, other bytes as base64. */
  public readable(id: string, row: Row): Row {
    const descriptor = this.descriptor(id);
    return Object.fromEntries(
      Object.entries(row).map(([column, value]) => {
        if (!Buffer.isBuffer(value)) return [column, value];
        const converter = descriptor.Columns.find((c) => c.Name === column)?.Converter;
        return [column, converter ? converter.fromDB(value, row, descriptor.Converters.get(column)?.Options) : value.toString('base64')];
      }),
    );
  }

  /** Rows of `id` whose `column` holds one of `values`, `chunk` values per statement; soft-deleted and archived rows included. */
  public async where(id: string, column: string, values: readonly unknown[], columns?: readonly string[]): Promise<Row[]> {
    const { model } = this.entry(id);
    const rows: Row[] = [];
    for (const chunk of this.chunks(values)) {
      const { query } = createQuery(model, SelectQueryBuilder);
      query.withDeleted().withArchived();
      if (columns) query.columns([...columns]);
      query.whereIn(column, chunk);
      rows.push(...(await query.asRaw<Row[]>()));
    }
    return rows;
  }

  /** The keys of a step's rows: every path walked from the subject's key, one statement per hop and chunk, no joins. */
  public async keysAlong(step: PlanStep, subjectPk: string, subjectKey: unknown): Promise<unknown[]> {
    const keys: unknown[] = [];
    for (const path of step.paths) keys.push(...(await this.walk(path, subjectPk, [subjectKey])));
    return distinct(keys);
  }

  private async walk(path: readonly GraphEdge[], column: string, start: readonly unknown[]): Promise<unknown[]> {
    let keys = [...start];
    let at = column;
    for (const e of path) {
      if (keys.length === 0) return [];
      // A key that references another column than the primary key: read that column of the rows reached so far.
      if (e.toColumn !== at) keys = distinct((await this.where(e.to, at, keys, [e.toColumn])).map((r) => valueOf(r, e.toColumn)));
      const pk = this.pk(e.from);
      keys = distinct((await this.where(e.from, e.column, keys, [pk])).map((r) => valueOf(r, pk)));
      at = pk;
    }
    return keys;
  }
}
