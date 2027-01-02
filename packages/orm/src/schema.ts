import { ColumnType } from './enums.js';
import type { IColumnDescriptor, IModelDescriptor } from './interfaces.js';

/**
 * SQL column type → JSON-schema shape; unlisted types fall back to `string`.
 *
 * The keys must be the strings a DRIVER puts in `IColumnDescriptor.Type`, compared as
 * {@link normalizeSqlType} spells them: in lower case, without a `(...)` size and without
 * `unsigned`, `signed` and `zerofill`. Every driver stores the column's own type verbatim ( see
 * orm-mysql / orm-mssql / orm-sqlite `tableInfo` ), so a `ColumnType` member whose value does
 * not name the SQL type the way the database reports it will never match, and the column
 * silently falls back to `string`.
 * That is why 'datetime' sits here next to `ColumnType.DATE_TIME` ( = 'dateTime' ), which
 * neither MySQL nor MSSQL ever emits.
 *
 * Known remaining mismatches with mysql2's real output, left alone on purpose - correcting
 * them changes an already-published schema for columns nobody has complained about:
 *   - `bit` arrives as a Buffer, not a number,
 *   - `set` arrives as a comma-separated string unless SetValueConverter is attached,
 *   - `blob` / `binary` / `varbinary` arrive as Buffers and fall through to `string`.
 *
 * The values here are what a client may SEND. Where the driver hands something else BACK -
 * mysql2's stringified DECIMAL - that driver says so through `OrmDriver.ResponseSchemaTypes`
 * rather than bending this shared map, which every driver reads.
 */
const SQL_TYPE_TO_SCHEMA: Record<string, any> = {
  [ColumnType.TINY_INTEGER]: { type: 'integer' },
  [ColumnType.SMALL_INTEGER]: { type: 'integer' },
  [ColumnType.MEDIUM_INTEGER]: { type: 'integer' },
  [ColumnType.INTEGER]: { type: 'integer' },
  [ColumnType.BIG_INTEGER]: { type: 'integer' },
  // SQLite's spellings of int() and float() columns, and its numeric affinity
  integer: { type: 'integer' },
  'big int': { type: 'integer' },
  real: { type: 'number' },
  numeric: { type: 'number' },
  [ColumnType.DECIMAL]: { type: 'number' },
  [ColumnType.FLOAT]: { type: 'number' },
  [ColumnType.DOUBLE]: { type: 'number' },
  [ColumnType.BIT]: { type: 'number' },
  [ColumnType.BOOLEAN]: { type: 'boolean' },
  [ColumnType.DATE]: { type: 'string', format: 'date' },
  [ColumnType.DATE_TIME]: { type: 'string', format: 'date-time' },
  // MySQL and MSSQL both report DATETIME as 'datetime'; ColumnType.DATE_TIME above never matches.
  datetime: { type: 'string', format: 'date-time' },
  [ColumnType.TIMESTAMP]: { type: 'string', format: 'date-time' },
  // PostgreSQL and MSSQL report their zone-aware types under these names.
  timestamptz: { type: 'string', format: 'date-time' },
  datetimeoffset: { type: 'string', format: 'date-time' },
  datetime2: { type: 'string', format: 'date-time' },
  [ColumnType.JSON]: { type: 'object' },
  [ColumnType.SET]: { type: 'array', items: { type: 'string' } },
};

/**
 * Which side of the wire a model schema describes. `request` is what a client may SEND
 * ( the model used as `@Body()` ), `response` is what the API hands BACK.
 */
export type ModelSchemaKind = 'request' | 'response';

/**
 * Builds a JSON schema from a model's columns, stored on `descriptor.Schema` /
 * `descriptor.ResponseSchema` at model load. `Ignore` columns are excluded and relations
 * are omitted. The descriptor's `ComputedProperties` are added, never as `required`.
 *
 * The two flavours differ in four ways, facts about what each side of the wire can carry:
 *   - the response flavour drops `descriptor.Hidden` ( the model's `@Hidden()` properties ):
 *     `dehydrate()` and `dehydrateWithRelations()` omit those columns unconditionally, so no
 *     response can ever carry them - rbac's User hides `Password`,
 *   - the request flavour drops `descriptor.Guarded` ( the `@Guarded()` properties ): `fill()`
 *     never takes those columns from a request, but a response carries them,
 *   - the driver may override a type it returns differently from what it accepts,
 *   - nothing is `required`: a response is partial by construction ( `skipUndefined`
 *     drops columns the query did not select ).
 *
 * @param descriptor - the model descriptor to describe
 * @param kind - which contract to build, defaults to the write one
 */
export function buildModelJsonSchema(descriptor: IModelDescriptor, kind: ModelSchemaKind = 'request'): any {
  const properties: Record<string, any> = {};
  const required: string[] = [];
  const hidden = kind === 'response' ? new Set(descriptor.Hidden ?? []) : new Set<string>();
  const guarded = kind === 'request' ? new Set(descriptor.Guarded ?? []) : new Set<string>();
  const overrides = kind === 'response' ? driverResponseTypes(descriptor) : {};

  for (const col of descriptor.Columns ?? []) {
    if (!col || col.Ignore || !col.Name || hidden.has(col.Name) || guarded.has(col.Name)) {
      continue;
    }
    properties[col.Name] = columnToSchema(col, overrides, descriptor.Converters?.get(col.Name)?.Class, descriptor.Converters?.get(col.Name)?.Options);
    if (!col.Nullable && !col.AutoIncrement) {
      required.push(col.Name);
    }
  }

  for (const [name, computed] of descriptor.ComputedProperties ?? []) {
    if (!hidden.has(name) && !descriptor.Columns?.some((c) => c?.Name === name)) {
      properties[name] = computed.schema;
    }
  }

  const schema: any = { type: 'object', properties };
  if (kind === 'request' && required.length > 0) {
    schema.required = required;
  }
  return schema;
}

/**
 * Per-SQL-type response overrides declared by the driver this model is bound to, or an
 * empty map for a model with no connection yet ( then the shared defaults stand ).
 *
 * Read structurally rather than through the OrmDriver type: this module is imported by
 * the descriptor building path and must not pull the driver module in with it.
 *
 * @param descriptor - the model descriptor whose driver is asked
 */
function driverResponseTypes(descriptor: IModelDescriptor): Record<string, any> {
  return (descriptor.Driver as { ResponseSchemaTypes?: Record<string, any> } | null | undefined)?.ResponseSchemaTypes ?? {};
}

/**
 * Is `ctor` the converter class called `name`, or a subclass of it?
 *
 * Matched by NAME along the prototype chain rather than with `instanceof`: this module sits on
 * the descriptor-building path and importing the converter classes from `interfaces.js` as
 * VALUES would drag the query-builder / driver / model graph in with them.
 *
 * The chain walk is what makes a driver's own converter count: a driver may register a subclass
 * **as** `DatetimeValueConverter`, and an exact name comparison would miss it.
 *
 * @param ctor - converter class to test ( or the constructor of a converter instance )
 * @param name - base converter class name to look for
 */
function isConverterNamed(ctor: unknown, name: string): boolean {
  let current = ctor;

  while (typeof current === 'function') {
    if ((current as { name?: string }).name === name) {
      return true;
    }
    current = Object.getPrototypeOf(current);
  }

  return false;
}

/** The JSON-schema property {@link columnToSchema} builds for one column. */
export interface IColumnJsonSchema {
  type?: string;
  format?: string;
  maxLength?: number;
  description?: string;
  nullable?: boolean;
  items?: IColumnJsonSchema;
  enum?: unknown[];
  [keyword: string]: unknown;
}

const SQL_TYPE_LOOKUP: Record<string, any> = lowerCaseKeys(SQL_TYPE_TO_SCHEMA);

function lowerCaseKeys(map: Record<string, any>): Record<string, any> {
  return Object.fromEntries(Object.entries(map).map(([key, value]) => [key.toLowerCase(), value]));
}

const SIGN_ATTRIBUTES = new Set(['unsigned', 'signed', 'zerofill']);

// Each `(...)` group becomes a space. A scan, not a regular expression: the type text comes from the database and
// `/\([^)]*\)/` backtracks quadratically on a run of unclosed `(`.
function withoutParenthesised(text: string): string {
  let out = '';
  let from = 0;

  for (;;) {
    const open = text.indexOf('(', from);
    const close = open < 0 ? -1 : text.indexOf(')', open);
    if (close < 0) {
      return out + text.slice(from);
    }

    out += text.slice(from, open) + ' ';
    from = close + 1;
  }
}

/**
 * A declared SQL type as one comparable name: lower case, without a `(...)` size and without `unsigned`, `signed` and
 * `zerofill`. SQLite reports the type as declared (`INTEGER UNSIGNED`, `DECIMAL(10,2)`), the other drivers a
 * lower-case DATA_TYPE.
 *
 * @param type - the type a driver put in `IColumnDescriptor.Type`
 */
export function normalizeSqlType(type: string): string {
  return withoutParenthesised(type.toLowerCase())
    .split(/\s+/)
    .filter((token) => token && !SIGN_ATTRIBUTES.has(token))
    .join(' ');
}

function baseColumnSchema(col: IColumnDescriptor, overrides: Record<string, any>): IColumnJsonSchema {
  const key = normalizeSqlType(col.Type ?? '');
  const schema: IColumnJsonSchema = { ...(overrides[key] ?? SQL_TYPE_LOOKUP[key] ?? { type: 'string' }) };
  return schema;
}

/**
 * Maps a column descriptor to a JSON-schema property based on its SQL type.
 * Adds `maxLength`, `description` and `nullable` when the column has them.
 *
 * @param col - column to describe
 * @param overrides - per-type shapes that win over the shared map ( response flavour only ), keyed by type in any case
 * @param declaredConverter - converter class the model's decorators asked for, from
 *                            `descriptor.Converters` ( `@DateTime()`, `@CreatedAt()`, ... )
 * @param declaredOptions - the `Options` the decorator stored next to that converter
 */
export function columnToSchema(col: IColumnDescriptor, overrides: Record<string, any> = {}, declaredConverter?: unknown, declaredOptions?: { as?: string }): IColumnJsonSchema {
  // The declared class wins over the resolved instance: a decorator is an explicit statement
  // about the property, while the instance is only there when the container had the converter
  // registered on that connection.
  const converter = declaredConverter ?? (col.Converter as { constructor?: unknown } | null | undefined)?.constructor;

  const schema = baseColumnSchema(col, lowerCaseKeys(overrides));

  if (isConverterNamed(converter, 'BooleanValueConverter')) {
    schema.type = 'boolean';
    delete schema.format;
  }

  // the decorator fixes the JS type, whatever type a driver reports for int8
  if (isConverterNamed(converter, 'Int64ValueConverter')) {
    schema.type = declaredOptions?.as === 'number' ? 'integer' : 'string';
    delete schema.format;
  }

  /**
   * A datetime converter is attached by @DateTime(), @CreatedAt(), @UpdatedAt(), @SoftDelete()
   * and @Archived(), all of which reject any property that is not a Luxon `DateTime`. So the
   * value travels as an ISO-8601 string whatever the STORAGE type is, and the SQL type alone
   * does not say so:
   *   - sqlite compiles `dateTime()` down to TEXT and `PRAGMA table_info` reports TEXT back,
   *   - a legacy MySQL table may keep timestamps in a VARCHAR or an INT.
   * Both fell through `SQL_TYPE_TO_SCHEMA` to a bare `{ type: 'string' }` ( or an integer ),
   * and `format: date-time` is the ONLY signal downstream: a generated client reads such a
   * property as plain text and skips the date conversion entirely.
   *
   * A `date` column keeps `format: date`. The decorator says how the value is CONVERTED, not
   * that the database suddenly stores a time of day, and `date` is a date-time to every
   * generator that cares.
   */
  const isDateTime = isConverterNamed(converter, 'DatetimeValueConverter');
  if (isDateTime && schema.format !== 'date') {
    schema.type = 'string';
    schema.format = 'date-time';
  }

  // `maxLength` copied from a VARCHAR that happens to hold a timestamp describes the storage,
  // not the contract - and published on a response it lets a generated validator reject a
  // perfectly good ISO-8601 string that is a few characters longer than the column.
  if (schema.type === 'string' && !isDateTime && col.MaxLength > 0) {
    schema.maxLength = col.MaxLength;
  }

  if (col.Comment) {
    schema.description = col.Comment;
  }

  if (col.Nullable) {
    schema.nullable = true;
  }

  return schema;
}
