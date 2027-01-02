import _ from 'lodash';
import { DateTime } from 'luxon';
import { OrmException } from './exceptions.js';
import { InvalidArgument } from '@spinajs/exceptions';
import { ModelToSqlConverter, RelationType, ValueConverter, ObjectToSqlConverter, relationKeyColumns } from './interfaces.js';
import type { IUniversalConverterOptions, IColumnDescriptor, IDehydrateOptions, IModelDescriptor } from './interfaces.js';
import { RawQuery } from './builders/raw.js';
import { ModelBase } from './model.js';
import { columnToDb } from './column-values.js';
import { pkColumns, pkGeneration } from './primary-keys.js';
import { keyOfTarget } from './relation-keys.js';

/** How a datetime stored in a numeric column counts from the Unix epoch. */
export type DateTimeUnit = 'seconds' | 'milliseconds';

/** Options of the datetime converters, set by `@DateTime({ unit, unreadable })`. */
export interface IDateTimeConverterOptions {
  unit?: DateTimeUnit;

  /**
   * How a stored value that is no valid datetime is read: as `null`, the default, or as an invalid DateTime, for a
   * column where NULL has a meaning of its own, such as "never expires".
   */
  unreadable?: 'null' | 'invalid';
}

/** Options of the boolean converters, set by `@Bool({ nullable })`. */
export interface IBoolConverterOptions {
  /** Keep NULL as `null` in both directions instead of coercing it to `false` / `0`. */
  nullable?: boolean;
}

const EPOCH_TEXT = /^-?\d+(\.\d+)?$/;

function fromEpoch(value: number, unit: DateTimeUnit): DateTime {
  return unit === 'milliseconds' ? DateTime.fromMillis(value, { zone: 'utc' }) : DateTime.fromSeconds(value, { zone: 'utc' });
}

function describeInvalid(value: unknown): string {
  if (DateTime.isDateTime(value)) {
    return `an invalid DateTime (${value.invalidReason ?? 'invalid'})`;
  }
  if (value instanceof Date) {
    return 'an Invalid Date';
  }
  return typeof value === 'number' ? `the number ${value}` : 'a value';
}

/**
 * Normalises a value a datetime converter accepts into a valid DateTime in UTC, or null for no value
 * (`null`, `undefined`, `''`). Text without an offset is read as UTC, a number as `unit` since the epoch.
 * A present value that is no valid instant throws: written as NULL it would read as "no limit".
 */
export function toInstant(value: unknown, column?: string, unit: DateTimeUnit = 'seconds'): DateTime | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  const target = column === undefined ? 'parameter' : `column ${column}`;
  let dt: DateTime;
  if (DateTime.isDateTime(value)) {
    dt = value;
  } else if (value instanceof Date) {
    dt = DateTime.fromJSDate(value);
  } else if (typeof value === 'number') {
    dt = fromEpoch(value, unit);
  } else if (typeof value === 'string') {
    dt = DateTime.fromISO(value, { zone: 'utc' });
    if (!dt.isValid) {
      dt = DateTime.fromSQL(value, { zone: 'utc' });
    }
    if (!dt.isValid) {
      throw new InvalidArgument(`${target}: "${value}" is not an ISO 8601 or SQL datetime`);
    }
  } else {
    throw new InvalidArgument(`${target}: a ${value.constructor?.name ?? typeof value} is not a datetime`);
  }

  if (!dt.isValid) {
    throw new InvalidArgument(`${target}: ${describeInvalid(value)} is not a valid instant`);
  }

  return dt.toUTC();
}

/**
 * Reads a driver's datetime value (Date, DateTime, ISO or SQL text, a number of `unit` since the epoch) as a DateTime
 * in UTC; null for no value and for one that is not a valid datetime.
 */
export function instantFromDb(value: unknown, unit: DateTimeUnit = 'seconds'): DateTime | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }

  let dt: DateTime;
  if (DateTime.isDateTime(value)) {
    dt = value.toUTC();
  } else if (value instanceof Date) {
    dt = DateTime.fromJSDate(value, { zone: 'utc' });
  } else if (typeof value === 'number') {
    dt = fromEpoch(value, unit);
  } else {
    // eslint-disable-next-line @typescript-eslint/no-base-to-string -- the driver value may be any type; whatever is not text parses as invalid
    const text = String(value);
    dt = DateTime.fromISO(text, { zone: 'utc' });
    if (!dt.isValid) {
      dt = DateTime.fromSQL(text, { zone: 'utc' });
    }
    // pg int8, MSSQL bigint and mysql2 decimal arrive as text; ISO first, so an ISO basic date (20261019) stays a date
    if (!dt.isValid && EPOCH_TEXT.test(text)) {
      dt = fromEpoch(Number(text), unit);
    }
  }

  return dt.isValid ? dt : null;
}

export class JsonValueConverter extends ValueConverter {
  /** `null` and `undefined` stay as they are, so a nullable column holds SQL NULL rather than the text `null`. */
  public toDB(value: any, _model?: ModelBase, _column?: IColumnDescriptor, _options?: unknown, ...dehydrating: [IDehydrateOptions?]): any {
    if (value === null || value === undefined) {
      return value;
    }

    // dehydrate() passes a fifth argument: a payload carries the value itself, a statement carries JSON text
    if (dehydrating.length > 0) {
      return value;
    }

    return JSON.stringify(value);
  }

  /**
   * A driver may hand over a value it parsed already ( postgres json / jsonb ), so a value that is not a
   * string, or a string that is not JSON text, is that value itself.
   */
  public fromDB(value: any): any {
    if (value === null || value === undefined) {
      return null;
    }

    if (typeof value !== 'string') {
      return value;
    }

    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
}

/**
 * UUid converter to & from db as binary
 */
export class UuidConverter extends ValueConverter {
  /** 16 bytes are already the database form ( a key read back raw, a value copied from a row ) and are returned as they are. */
  public toDB(value: string | Uint8Array, model?: ModelBase, column?: IColumnDescriptor, options?: unknown): Buffer | Uint8Array | null;
  /** `dehydrate()` passes the dehydrate options, `undefined` included, and gets the dashed text. */
  public toDB(value: string | Uint8Array, model: ModelBase | undefined, column: IColumnDescriptor | undefined, options: unknown, dehydrateOptions: IDehydrateOptions | undefined): string | null;
  public toDB(value: string | Uint8Array, _model?: ModelBase, _column?: IColumnDescriptor, _options?: unknown, ...dehydrating: [IDehydrateOptions?]): Buffer | Uint8Array | string | null {
    if (!value) {
      return null;
    }

    // dehydrate() passes a fifth argument: a payload carries the dashed text, a statement the 16 bytes
    const toText = dehydrating.length > 0;

    if (typeof value !== 'string') {
      if (value.length === 16) {
        return toText ? this.fromDB(value) : value;
      }

      throw new InvalidArgument(`a uuid in database form is 16 bytes, got ${value.length}`);
    }

    if (toText) {
      return value;
    }

    const buffer = Buffer.alloc(16);
    buffer.write(value.replace(/-/g, ''), 'hex');

    return buffer;
  }

  public fromDB(value: Uint8Array | string | null | undefined) {
    if (!value) {
      return null;
    }

    // Rebuild the canonical dashed 36-char form (8-4-4-4-12) so a save/load
    // round-trip preserves the original key identity ( toDB strips the dashes
    // back to a 16-byte BINARY ).
    const isBytes = value instanceof Uint8Array;
    const hex = isBytes ? Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('hex') : String(value).replace(/-/g, '');

    if (hex.length !== 32) {
      // not 16 bytes: adding the dashes would emit a malformed uuid
      return isBytes ? hex : String(value);
    }

    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
}

function isoInstant(value: unknown, column?: IColumnDescriptor): string | null {
  return toInstant(value, column?.Name)?.toISO() ?? null;
}

/**
 * Universal converter for "type column" tables - text columns whose runtime
 * type is decided by a sibling column (named by `options.TypeColumn`).
 *
 * Values are stored & read in canonical form: numbers as decimal text, booleans
 * as `'true'` / `'false'`, dates / times / datetimes as ISO 8601, json as JSON.
 * A datetime is an instant by the rules of the datetime converters: written in UTC, read as a DateTime in UTC.
 */
export class UniversalValueConverter extends ValueConverter {
  public toDB(value: any, model: ModelBase, column: IColumnDescriptor, options: IUniversalConverterOptions) {
    // null / undefined can't be type-converted - persist as-is
    if (value === null || value === undefined) {
      return value;
    }

    const type = model ? (model as any)[options.TypeColumn] : (typeof value).toLowerCase();
    switch (type) {
      case 'boolean':
        return value ? 'true' : 'false';
      case 'datetime':
        return isoInstant(value, column);
      case 'date':
        return (value as DateTime).toISODate();
      case 'time':
        return (value as DateTime).toISOTime({ includeOffset: false });
      case 'float':
      case 'number':
        return (value as number).toString();
      case 'json':
        return JSON.stringify(value);
      case 'string':
      default:
        return value;
    }
  }

  public fromDB(value: any, raw: any, options: IUniversalConverterOptions) {
    // nothing to parse for empty values
    if (value === null || value === undefined || value === '') {
      return value;
    }

    switch (raw[options.TypeColumn]) {
      case 'boolean':
        return value === 'true';
      case 'datetime':
        return instantFromDb(value);
      case 'date':
      case 'time':
        return DateTime.fromISO(value as string);
      case 'float':
        return parseFloat(value as string);
      case 'number':
        return parseInt(value as string, 10);
      case 'json':
        return _.isObject(value) ? value : JSON.parse(value as string);
      case 'string':
      default:
        return value;
    }
  }
}

/**
 * An `auto` key without a value stays out of the row, so the column default generates it. A converter would
 * turn the missing value into NULL ( `UuidConverter`, `Int64ValueConverter` ), and NULL is written over the default.
 */
function isKeyLeftToDatabase(descriptor: IModelDescriptor, column: string, value: unknown): boolean {
  return (value === null || value === undefined || value === '') && pkColumns(descriptor).includes(column) && pkGeneration(descriptor, column) === 'auto';
}

export class StandardModelToSqlConverter extends ModelToSqlConverter {
  public toSql(model: ModelBase<unknown>): unknown {
    const obj = {};
    // Foreign-key columns are normally written via their relation (`relationForeignKeys()`
    // sets obj[ForeignKey] from the related model). But a FK column with no
    // backing relation on the model (e.g. a plain owner-id column such as
    // user_sessions.UserId) would otherwise never be serialized at all, breaking
    // INSERTs that hit its NOT NULL constraint. So only skip FK columns that an
    // actual relation manages; serialize unrelated FK columns like normal ones.
    const managedForeignKeys = relationKeyColumns(model.ModelDescriptor!);

    model.ModelDescriptor!.Columns?.filter((x) => !x.Virtual && !x.Ignore && (!x.IsForeignKey || !managedForeignKeys.has(x.Name))).forEach((c) => {
      const val = (model as any)[c.Name];
      // the column's default is an expression only the database can evaluate
      if (val === undefined && c.DefaultValue instanceof RawQuery) {
        return;
      }
      if (!c.PrimaryKey && !c.Nullable && (val === null || val === undefined || val === '')) {
        throw new OrmException(`Field ${c.Name} cannot be null`);
      }
      if (isKeyLeftToDatabase(model.ModelDescriptor!, c.Name, val)) {
        return;
      }
      (obj as any)[c.Name] = c.Converter ? c.Converter.toDB(val, model, c, model.ModelDescriptor!.Converters.get(c.Name)?.Options) : val;
    });

    return Object.assign(obj, this.relationForeignKeys(model));
  }
}

export class StandardObjectToSqlConverter extends ObjectToSqlConverter {
  public toSql(model: unknown, descriptor: IModelDescriptor): unknown {
    const obj = {};
    const relArr = [...descriptor.Relations.values()];
    const foreignKeys = relationKeyColumns(descriptor);

    descriptor.Columns.filter((c) => !c.Virtual && !c.Ignore).forEach((c) => {
      const given: unknown = (model as any)[c.Name];
      if (given === undefined) return;

      // Only a foreign key takes the key of a model: in any other column, such as a JSON one, the model is the value.
      const isTarget = given instanceof ModelBase && foreignKeys.has(c.Name);
      const val = isTarget ? keyOfTarget(descriptor, c.Name, given) : given;
      if (isTarget && (val === null || val === undefined)) {
        throw new OrmException(`Field ${c.Name} of ${descriptor.Name} holds a ${given.constructor.name} without a key value; save it first`);
      }

      (obj as any)[c.Name] = c.Converter ? c.Converter.toDB(val, undefined as unknown as ModelBase, c, descriptor.Converters.get(c.Name)?.Options) : val;
    });

    relArr
      .filter((r) => r.Type === RelationType.One)
      .forEach((r) => {
        const target: unknown = (model as any)[r.Name];
        if (target instanceof ModelBase) {
          (obj as any)[r.ForeignKey] = columnToDb(descriptor, r.ForeignKey, Reflect.get(target, r.PrimaryKey));
        }
      });

    return obj;
  }
}

export type Int64Mode = 'string' | 'number' | 'bigint';

export interface IInt64ConverterOptions {
  as: Int64Mode;
}

const INT64_TEXT = /^-?\d+$/;

function exactInt64(value: unknown): bigint {
  if (typeof value === 'bigint') {
    return value;
  }

  if (typeof value === 'number') {
    if (!Number.isInteger(value)) {
      throw new OrmException(`int64 column holds a value that is not an integer: ${value}`);
    }

    if (!Number.isSafeInteger(value)) {
      throw new OrmException(`int64 value ${value} arrived from the driver as an unsafe number and has lost precision`);
    }

    return BigInt(value);
  }

  if (typeof value === 'string' && INT64_TEXT.test(value.trim())) {
    return BigInt(value.trim());
  }

  throw new OrmException(`int64 column holds a value that is not an integer: ${String(value)}`);
}

/**
 * Reads a 64-bit integer column as one JS type whatever the driver returns: pg hands `int8` back
 * as a string, sqlite3 and mysql2 as a number.
 */
export class Int64ValueConverter extends ValueConverter {
  public toDB(value: unknown): string | number | null {
    if (value === null || value === undefined) {
      return null;
    }

    if (typeof value === 'bigint') {
      return value.toString();
    }

    if (typeof value === 'number' && Number.isSafeInteger(value)) {
      return value;
    }

    if (typeof value === 'string' && INT64_TEXT.test(value.trim())) {
      return value.trim();
    }

    // eslint-disable-next-line @typescript-eslint/no-base-to-string -- the rejected value is shown whatever its type
    throw new InvalidArgument(`int64 value must be a safe integer, a decimal string or a bigint, got ${String(value)}`);
  }

  public fromDB(value: unknown, _rawData?: unknown, options?: IInt64ConverterOptions): string | number | bigint | null {
    if (value === null || value === undefined) {
      return null;
    }

    const exact = exactInt64(value);

    switch (options?.as ?? 'string') {
      case 'bigint':
        return exact;
      case 'number':
        if (exact > BigInt(Number.MAX_SAFE_INTEGER) || exact < BigInt(Number.MIN_SAFE_INTEGER)) {
          throw new OrmException(`int64 value ${exact} is beyond Number.MAX_SAFE_INTEGER; declare the column @Int64('string') or @Int64('bigint')`);
        }
        return Number(exact);
      default:
        return exact.toString();
    }
  }
}
