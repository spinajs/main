/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable @typescript-eslint/no-unsafe-return */
/* eslint-disable prettier/prettier */
import { Injectable, Singleton } from '@spinajs/di';
import { extractDecoratorPropertyDescriptor, IColumnDescriptor, IModelDescriptor, instantFromDb, IUniversalConverterOptions, ModelBase, toInstant, UniversalValueConverter } from '@spinajs/orm';
import _ from 'lodash';
import { DateTime } from 'luxon';

/**
 * Value converter for the configuration table.
 *
 * The universal primitives (number / float / string / boolean / json / date /
 * time / datetime) are handled by {@link UniversalValueConverter}; this subclass
 * adds the configuration-specific composite types on top:
 *
 *   - `oneOf` / `file`            -> plain string
 *   - `range`                     -> number
 *   - `manyOf`                    -> JSON array (string[])
 *   - `date-range` / `time-range` / `datetime-range` -> DateTime[], ISO values joined by ';'
 *
 * All values are stored & read in canonical form (ISO dates/times, decimal
 * numbers, `true`/`false` booleans). A `datetime` and each end of a
 * `datetime-range` is an instant, as in {@link UniversalValueConverter}: written
 * in UTC, read as a DateTime in UTC, text without an offset taken as UTC.
 *
 * `toDB` is the single conversion point: it canonicalizes whatever shape the
 * value happens to be in (an already-typed model value such as a luxon
 * `DateTime`, or the loose JSON the http layer assigns straight from a request -
 * ISO strings, numeric strings, `'1'`/`'0'` booleans). Callers therefore don't
 * have to pre-coerce; they validate and hand the raw value over.
 *
 * `@Injectable()` because the ORM attaches a decorator's converter only when its class is registered in DI.
 */
@Singleton()
@Injectable()
export class DbConfigValueConverter extends UniversalValueConverter {
  public toDB(value: any, model: ModelBase, column: IColumnDescriptor, options: IUniversalConverterOptions): any {
    if (value === null || value === undefined) {
      return value;
    }

    switch (this.resolveType(value, model, options)) {
      case 'oneOf':
      case 'file':
        return value as string;
      case 'range':
        return Number(value).toString();
      case 'manyOf':
      case 'json':
        return JSON.stringify(value);
      case 'boolean':
        return this.toBool(value) ? 'true' : 'false';
      case 'date':
        return this.toDateTime(value).toISODate();
      case 'time':
        return this.isoTime(value);
      // not left to super: without a model only resolveType() knows the value is a datetime
      case 'datetime':
        return this.isoInstant(value, column);
      case 'date-range':
        return (value as unknown[]).map((x) => this.toDateTime(x).toISODate()).join(';');
      case 'time-range':
        return (value as unknown[]).map((x) => this.isoTime(x)).join(';');
      case 'datetime-range':
        return (value as unknown[]).map((x) => this.isoInstant(x, column)).join(';');
      default:
        return super.toDB(value, model, column, options);
    }
  }

  /** Accepts an already-typed `DateTime` or an ISO string. */
  private toDateTime(value: unknown): DateTime {
    return DateTime.isDateTime(value) ? value : DateTime.fromISO(value as string);
  }

  /** The time as written: an offset is dropped, not applied, and UTC skips no hour on the day of a clock change. */
  private isoTime(value: unknown): string | null {
    const time = DateTime.isDateTime(value) ? value : DateTime.fromISO(value as string, { zone: 'utc', setZone: true });
    return time.toISOTime({ includeOffset: false });
  }

  private isoInstant(value: unknown, column?: IColumnDescriptor): string | null {
    return toInstant(value, column?.Name)?.toISO() ?? null;
  }

  /** Accepts a real boolean or the canonical / numeric string forms. */
  private toBool(value: unknown): boolean {
    if (typeof value === 'string') {
      return value === '1' || value === 'true';
    }
    return Boolean(value);
  }

  public fromDB(value: any, raw: any, options: IUniversalConverterOptions): any {
    if (value === null || value === undefined || value === '') {
      return value;
    }

    switch (raw[options.TypeColumn]) {
      case 'oneOf':
      case 'file':
        return value as string;
      case 'range':
        return Number(value);
      case 'manyOf':
        return _.isArray(value) ? value : (JSON.parse(value as string) as string[]);
      case 'date-range':
      case 'time-range':
        return (value as string).split(';').map((x) => DateTime.fromISO(x));
      case 'datetime-range':
        return (value as string).split(';').map((x) => instantFromDb(x));
      default:
        return super.fromDB(value, raw, options);
    }
  }

  private resolveType(value: any, model: ModelBase, options: IUniversalConverterOptions): string {
    if (model) {
      return (model as any)[options.TypeColumn];
    }

    // no model context (eg. a static insert of a plain object) - infer from the runtime value
    if (DateTime.isDateTime(value)) {
      return 'datetime';
    }
    if (_.isArray(value) && value.length > 0 && value.every((x) => DateTime.isDateTime(x))) {
      return 'datetime-range';
    }
    if (_.isObject(value)) {
      return 'json';
    }
    return (typeof value).toLowerCase();
  }
}

/**
 * Attaches {@link DbConfigValueConverter} to a model property, reading the
 * entry type from `typeColumn` (defaults to `Type`).
 */
export function DbConfigValue(typeColumn = 'Type') {
  return extractDecoratorPropertyDescriptor((model: IModelDescriptor, _target: any, propertyKey: string) => {
    model.Converters.set(propertyKey, {
      Class: DbConfigValueConverter,
      Options: { TypeColumn: typeColumn },
    });
  });
}
