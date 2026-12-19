import { AsyncService, DI, Singleton } from '@spinajs/di';
import { parseDuration } from '@spinajs/durable';
import { Orm, extractModelDescriptor } from '@spinajs/orm';
import type { IColumnDescriptor, IModelDescriptor, ModelBaseClass } from '@spinajs/orm';

import { declaredColumns, declaredModel, declaredSubject } from './decorators.js';
import type { PersonalDataCategory, PersonalDataOptions, PersonalModelOptions } from './decorators.js';
import { PrivacyConfigError } from './errors.js';
import type { ErasureReport } from './listener.js';

export type ErasedValue = { readonly kind: 'value'; readonly value: string | number | boolean | null } | { readonly kind: 'unique' };

export interface Retention {
  readonly ms: number;
  /** The column the time counts from. */
  readonly from: string;
}

export interface PersonalColumnSpec {
  readonly column: string;
  readonly category: PersonalDataCategory;
  readonly erased: ErasedValue;
  /** undefined: the table info was not loaded, checked at the first erase */
  readonly nullable: boolean | undefined;
  readonly retention?: Retention;
  readonly purpose?: string;
}

export interface PersonalModelSpec {
  readonly model: ModelBaseClass;
  readonly id: string;
  readonly table: string;
  readonly pk: string;
  readonly connection: string | undefined;
  readonly erase: 'blank' | 'delete';
  readonly columns: readonly PersonalColumnSpec[];
  readonly hidden: readonly string[];
  readonly retention?: Retention;
  readonly purpose?: string;
}

export interface DataSubjectSpec {
  readonly model: ModelBaseClass;
  readonly id: string;
  readonly table: string;
  readonly pk: string;
  /** The prefix of dataSubject strings; default the table name. */
  readonly type: string;
}

/** Formats `<type>:<id>`, the dataSubject string audit events carry. */
export function dataSubjectKey(type: string, id: string | number): string {
  return `${type}:${id}`;
}

/**
 * The subject's connection commits as late as it can, so a report whose subject step did not commit belongs to an
 * erasure that has to be rerun. A subject model without personal columns keeps its row and has no step of its own, nor
 * a connection that commits last: there every write has to have committed.
 */
export function subjectErased(registry: PersonalDataRegistry, report: ErasureReport): boolean {
  const spec = registry.subject(report.subject.split(':')[0]);
  if (registry.personal(spec.model) === undefined) return report.steps.some((s) => s.committed) && report.steps.every((s) => s.committed || s.action === 'shared');
  return report.steps.some((s) => s.model === spec.id && (s.action === 'blank' || s.action === 'delete') && s.committed);
}

const YEARS = /^\s*(\d+)\s*y\s*$/i;

// parseDuration of @spinajs/durable stops at weeks; a retention is usually stated in years.
function durationOf(value: string, at: string): number {
  const years = YEARS.exec(value);
  try {
    return parseDuration(years ? `${Number(years[1]) * 365}d` : value);
  } catch {
    throw new PrivacyConfigError(`${at}: retention '${value}' is not a duration (use e.g. 90d, 26w or 2y)`);
  }
}

function assertKeyed(d: IModelDescriptor, at: string): void {
  if (d.PrimaryKey.length !== 1) throw new PrivacyConfigError(`${at} on ${d.Name}: needs a single-column primary key, it has ${d.PrimaryKey.length}`);
}

// TableMissing is false only once the ORM read the table (or the manifest listed it); before that `Columns` holds only
// the columns a decorator created, so a missing column there proves nothing.
const tableRead = (d: IModelDescriptor): boolean => d.TableMissing === false;

function retentionOf(d: IModelDescriptor, value: string, from: string | undefined, at: string): Retention {
  const ms = durationOf(value, at);
  const column = from ?? (d.Timestamps.CreatedAt || undefined);
  if (column === undefined) throw new PrivacyConfigError(`${at}: retention needs a column to count from; ${d.Name} has no @CreatedAt column, so name one in retentionFrom`);
  if (from !== undefined && tableRead(d) && !d.Columns.some((c) => c.Name === from)) throw new PrivacyConfigError(`${at}: retentionFrom names ${from}, which is no column of ${d.TableName}`);
  return { ms, from: column };
}

function isUnique(d: IModelDescriptor, column: string, c: IColumnDescriptor | undefined): boolean {
  if (c?.Unique || (c?.UniqueConstraints?.length ?? 0) > 0 || d.ColumnSpecs?.get(column)?.unique === true) return true;
  return [...(d.Indexes?.values() ?? [])].some((index) => index.unique && index.columns.includes(column));
}

function assertWritable(at: string, erased: ErasedValue, unique: boolean, nullable: boolean | undefined): void {
  if (erased.kind === 'unique') return;
  if (unique) throw new PrivacyConfigError(`${at}: the column is under a unique index, so a constant erased value collides at the second erasure; use erasedValue: 'unique'`);
  if (erased.value === null && nullable === false) throw new PrivacyConfigError(`${at}: the column is NOT NULL, so erasure needs an erasedValue`);
}

function columnSpec(d: IModelDescriptor, column: string, o: PersonalDataOptions, model: PersonalModelOptions | undefined): PersonalColumnSpec {
  const at = `@PersonalData on ${d.Name}.${column}`;
  const c = d.Columns.find((x) => x.Name === column);
  if (!c && tableRead(d)) throw new PrivacyConfigError(`${at}: no such column in table ${d.TableName}`);
  // As resolveOrphanPolicy of @spinajs/orm: only a column the database described (NativeType) has a known Nullable.
  const nullable = c?.NativeType ? c.Nullable : undefined;
  const erased: ErasedValue = o.erasedValue === 'unique' ? { kind: 'unique' } : { kind: 'value', value: o.erasedValue ?? null };
  // Also for a model erased by delete: its rows are blanked when reached outward from a subject or step.
  assertWritable(at, erased, isUnique(d, column, c), nullable);
  return {
    column,
    category: o.category,
    erased,
    nullable,
    ...(o.retention === undefined ? {} : { retention: retentionOf(d, o.retention, o.retentionFrom ?? model?.retentionFrom, at) }),
    ...(o.purpose === undefined ? {} : { purpose: o.purpose }),
  };
}

function personalSpec(model: ModelBaseClass, d: IModelDescriptor): PersonalModelSpec | undefined {
  const columns = declaredColumns(model);
  const options = declaredModel(model);
  if (columns.size === 0 && options === undefined) return undefined;
  assertKeyed(d, '@PersonalData');
  return {
    model,
    id: d.Name,
    table: d.TableName,
    pk: d.PrimaryKey[0],
    connection: d.Connection || undefined,
    erase: options?.erase ?? 'blank',
    columns: [...columns].map(([column, o]) => columnSpec(d, column, o, options)),
    hidden: [...(d.Hidden ?? [])],
    ...(options?.retention === undefined ? {} : { retention: retentionOf(d, options.retention, options.retentionFrom, `@PersonalData.Model on ${d.Name}`) }),
    ...(options?.purpose === undefined ? {} : { purpose: options.purpose }),
  };
}

/** Resolved once the Orm has its descriptors; throws PrivacyConfigError for a bad declaration. */
@Singleton()
export class PersonalDataRegistry extends AsyncService {
  private readonly bySubject = new Map<string, DataSubjectSpec>();
  private readonly byModel = new Map<ModelBaseClass, PersonalModelSpec>();

  public async resolve(): Promise<void> {
    const orm = await DI.resolve(Orm);
    // Only the models the ORM loaded: a declared class it never loaded (an abstract base) has no table to resolve.
    for (const { type } of orm.Models) {
      const d = extractModelDescriptor(type);
      if (!d) continue;
      const personal = personalSpec(type, d);
      if (personal) this.byModel.set(type, personal);
      const subject = declaredSubject(type);
      if (subject) this.addSubject(type, d, subject.type ?? d.TableName);
    }
    await super.resolve();
  }

  private addSubject(model: ModelBaseClass, d: IModelDescriptor, type: string): void {
    assertKeyed(d, '@DataSubject');
    const other = this.bySubject.get(type);
    if (other) throw new PrivacyConfigError(`@DataSubject on ${d.Name}: type ${type} is taken by ${other.id}; give one of them its own type`);
    this.bySubject.set(type, { model, id: d.Name, table: d.TableName, pk: d.PrimaryKey[0], type });
  }

  public subjects(): readonly DataSubjectSpec[] {
    return [...this.bySubject.values()];
  }

  /** Throws PrivacyConfigError for an unknown type. */
  public subject(type: string): DataSubjectSpec {
    const spec = this.bySubject.get(type);
    if (!spec) throw new PrivacyConfigError(`no @DataSubject model has the type ${type}; known: ${[...this.bySubject.keys()].join(', ') || 'none'}`);
    return spec;
  }

  public personal(model: ModelBaseClass): PersonalModelSpec | undefined {
    return this.byModel.get(model);
  }

  public personalModels(): readonly PersonalModelSpec[] {
    return [...this.byModel.values()];
  }

  /** The value erasure writes into `column` of the row with key `pk`. */
  public erasedValueOf(spec: PersonalModelSpec, column: PersonalColumnSpec, pk: string | number): string | number | boolean | null {
    return column.erased.kind === 'unique' ? `erased:${spec.table}:${pk}` : column.erased.value;
  }
}
