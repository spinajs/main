import { ManifestMissing, type ColumnFamily, type ColumnSqlSpec, type Manifest, type ModelColumn, type ModelEntry, type ModelIndex, type SqlDialectProfile } from '@spinajs/manifest';
import { RawQuery } from './builders/raw.js';
import { ColumnType } from './enums.js';
import type { IColumnDescriptor } from './interfaces.js';
import { indexName } from './schema-diff/diff.js';
import { familiesOf, reportsNullability } from './schema-diff/families.js';
import { autoIncrementOf, columnSpecOf } from './schema-diff/target.js';

// buildModelJsonSchema and the converter lookup read ColumnType names, not families; uuid has no ColumnType and keeps its name
const FAMILY_TYPES: Record<ColumnFamily, string> = {
  integer: ColumnType.INTEGER,
  bigint: ColumnType.BIG_INTEGER,
  decimal: ColumnType.DECIMAL,
  float: ColumnType.FLOAT,
  text: ColumnType.STRING,
  boolean: ColumnType.BOOLEAN,
  date: ColumnType.DATE,
  time: ColumnType.TIME,
  datetime: ColumnType.DATE_TIME,
  json: ColumnType.JSON,
  binary: ColumnType.BINARY,
  uuid: 'uuid',
  enum: ColumnType.ENUM,
};

export interface IColumnDrift {
  model: string;
  table: string;
  connection: string;
  column: string;
  /**
   * `missing`: the table has no such column; `family`: its live type is of another family; `nullability`: the model
   * requires a value and states no default, while the table allows NULL or fills a default (D9: writes check the model);
   * `key`: a key the database generates (`@Primary() @Uuid()`) has no default in the table.
   */
  kind: 'missing' | 'family' | 'nullability' | 'key';
  message: string;
}

/** Throws ManifestMissing unless exactly one manifest model has the class and table name: a registered class does not say which package declared it. */
export function manifestModelEntry(manifest: Manifest, className: string, tableName: string): ModelEntry {
  const entries = manifest.models.filter((m) => m.className === className && m.tableName === tableName);
  if (entries.length === 0) throw new ManifestMissing(`model ${className} (table ${tableName}) is registered but not listed in the manifest models: rebuild the manifest ( spinajs build )`);
  if (entries.length > 1) throw new ManifestMissing(`model ${className} (table ${tableName}) matches more than one manifest model (${entries.map((e) => e.id).join(', ')})`);
  return entries[0];
}

/** A single-column key of the dialect's `rowidType`: the table's row id, which the database fills (SQLite's INTEGER PRIMARY KEY). */
function rowidKey(entry: ModelEntry, sql: ColumnSqlSpec, rowid: string, dialect: SqlDialectProfile | undefined): boolean {
  if (entry.columns.filter((c) => c.primary).length !== 1) return false;
  return sql.nativeType !== undefined ? sql.nativeType.toLowerCase() === rowid : familiesOf(rowid, dialect)?.includes(sql.family) === true;
}

function uniqueKey(entry: ModelEntry, sql: ColumnSqlSpec, dialect: SqlDialectProfile | undefined): boolean {
  const rule = dialect?.uniquePrimaryKey ?? 'all';
  if (rule !== 'indexed') return rule === 'all';
  if (entry.columns.filter((c) => c.primary).length !== 1) return false;
  const rowid = dialect?.rowidType;
  return rowid === undefined || !rowidKey(entry, sql, rowid, dialect);
}

/** Where the dialect has a row id, `tableInfo()` flags exactly that key, whatever the model states. */
function autoIncrementKey(entry: ModelEntry, column: ModelColumn, sql: ColumnSqlSpec, dialect: SqlDialectProfile | undefined): boolean {
  const rowid = dialect?.rowidType;
  if (rowid === undefined) return autoIncrementOf({ sql, primary: column.primary });
  return column.primary && rowidKey(entry, sql, rowid, dialect);
}

/**
 * The model's unique constraints: its unique `@Index`es and each non-key `@Column({ unique })`. Each is named as
 * migrate-diff names the indexes it creates; the name only groups the columns of one constraint.
 */
function uniqueIndexes(entry: ModelEntry): ModelIndex[] {
  const single = entry.columns.filter((c) => !c.primary && columnSpecOf(c).unique === true).map((c): ModelIndex => ({ columns: [c.name], unique: true }));
  return [...(entry.indexes ?? []).filter((i) => i.unique), ...single];
}

/** The model's column descriptors from the manifest alone, shaped as `dialect`'s driver's `tableInfo()` shapes them. */
export function manifestColumns(entry: ModelEntry, dialect?: SqlDialectProfile): IColumnDescriptor[] {
  const unique = uniqueIndexes(entry);
  return entry.columns.map((column) => {
    const sql = columnSpecOf(column);
    const native = sql.nativeType ?? FAMILY_TYPES[sql.family];
    const holding = unique.filter((i) => i.columns.includes(column.name));
    const constraints = holding.map((i) => indexName(entry.tableName, i));
    // only a dialect whose profile states it can target such an index with a NULL member
    const nullsNotDistinct = dialect?.nullsNotDistinct === true ? holding.filter((i) => i.nullsNotDistinct === true).map((i) => indexName(entry.tableName, i)) : [];
    return {
      Name: column.name,
      Type: native,
      NativeType: native,
      MaxLength: sql.length ?? -1,
      Comment: '',
      DefaultValue: sql.default !== null && typeof sql.default === 'object' ? RawQuery.create(sql.default.raw) : sql.default,
      Unsigned: sql.unsigned ?? false,
      Nullable: column.nullable,
      PrimaryKey: column.primary,
      AutoIncrement: autoIncrementKey(entry, column, sql, dialect),
      Converter: null,
      Schema: undefined,
      // A composite's member is not Unique: the untargeted onDuplicate() names every Unique column, which then matches
      // no constraint on sqlite or mssql. UniqueConstraints still groups it.
      Unique: (column.primary && uniqueKey(entry, sql, dialect)) || sql.unique === true || unique.some((i) => i.columns.length === 1 && i.columns[0] === column.name),
      ...(constraints.length > 0 ? { UniqueConstraints: constraints } : {}),
      ...(nullsNotDistinct.length > 0 ? { NullsNotDistinct: nullsNotDistinct } : {}),
      Uuid: false,
      Ignore: false,
      Aggregate: false,
      Virtual: false,
      IsForeignKey: false,
      ForeignKeyDescription: null,
    };
  });
}

/** How the table accepts a write without a value of a column the model requires without a default, if it does. */
function looserInTable(column: ModelColumn, sql: ColumnSqlSpec, found: IColumnDescriptor, dialect: SqlDialectProfile | undefined, filled: readonly string[]): string | undefined {
  if (column.nullable || column.primary || sql.default !== undefined || filled.includes(column.name)) return undefined;
  if (found.Nullable && reportsNullability(dialect, sql.family)) return 'is nullable';
  return found.DefaultValue !== null && found.DefaultValue !== undefined ? 'has a default' : undefined;
}

/**
 * D9: only declared columns are checked; a table column no model declares is a partial model (D19), never drift. `filled`: columns
 * the ORM sets on every new instance (`@Uuid`, `@CreatedAt`), whose nullability in the table never fails a write.
 */
export function columnDrift(entry: ModelEntry, live: IColumnDescriptor[], dialect: SqlDialectProfile | undefined, connection: string, filled: readonly string[] = [], databaseKeys: readonly string[] = []): IColumnDrift[] {
  const fold = dialect?.caseInsensitiveIdentifiers ? (name: string) => name.toLowerCase() : (name: string) => name;
  const out: IColumnDrift[] = [];
  for (const column of entry.columns) {
    const base = { model: entry.className, table: entry.tableName, connection, column: column.name };
    const found = live.find((l) => fold(l.Name) === fold(column.name));
    if (!found) {
      out.push({ ...base, kind: 'missing', message: `column ${column.name} of model ${entry.className} is missing from table ${entry.tableName} on connection ${connection}` });
      continue;
    }
    const sql = columnSpecOf(column);
    const families = familiesOf(found.NativeType || found.Type, dialect);
    if (families && !families.includes(sql.family)) {
      out.push({ ...base, kind: 'family', message: `column ${entry.tableName}.${column.name} is ${found.NativeType} on connection ${connection}, model ${entry.className} declares ${sql.family}` });
    }
    const looser = looserInTable(column, sql, found, dialect, filled);
    if (looser) {
      out.push({ ...base, kind: 'nullability', message: `column ${entry.tableName}.${column.name} ${looser} on connection ${connection}, model ${entry.className} requires a value and states no default: writes without one fail` });
    }
    if (databaseKeys.includes(column.name) && (found.DefaultValue === null || found.DefaultValue === undefined)) {
      out.push({ ...base, kind: 'key', message: `key column ${entry.tableName}.${column.name} of model ${entry.className} is left to the database (@Primary() @Uuid()) on connection ${connection}, but the table gives it no default: an insert without a key fails` });
    }
  }
  return out;
}
