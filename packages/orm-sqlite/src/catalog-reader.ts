import { NewInstance } from '@spinajs/di';
import type { Class } from '@spinajs/di';
import { CatalogReader, compareByName, ORM_DB_VALUE_CONVERTERS, QueryContext, RawQuery, referentialRule } from '@spinajs/orm';
import type { IColumnDescriptor, LiveForeignKey, LiveIndex, ValueConverter } from '@spinajs/orm';
import type { SqliteOrmDriver } from './index.js';
import type { IForeignKeyList, IIndexInfo, IIndexInfoList, ITableInfo } from './types.js';

const quoteSqliteIdentifier = (identifier: string) => `"${identifier.replace(/"/g, '""')}"`;

/** `PRAGMA schema.name("argument")`, unqualified without a schema. */
const pragmaOf = (name: string, argument: string, schema?: string) => `PRAGMA ${schema ? `${quoteSqliteIdentifier(schema)}.` : ''}${name}(${quoteSqliteIdentifier(argument)})`;

const QUOTED_DEFAULT = /^'((?:[^']|'')*)'$/;
const NUMERIC_DEFAULT = /^[+-]?\d+(\.\d+)?$/;

/** `dflt_value` is the default's SQL text: a literal becomes its value, anything else ( CURRENT_TIMESTAMP, an expression ) a RawQuery. */
function parseSqliteDefault(sql: unknown): unknown {
  if (typeof sql !== 'string') return sql ?? null;
  if (/^NULL$/i.test(sql)) return null;
  const quoted = QUOTED_DEFAULT.exec(sql);
  if (quoted) return quoted[1].replace(/''/g, "'");
  if (!NUMERIC_DEFAULT.test(sql)) return RawQuery.create(sql);
  const value = Number(sql);
  // an int64 default past 2^53 keeps its digits
  return Number.isInteger(value) && !Number.isSafeInteger(value) ? sql : value;
}

@NewInstance()
export class SqliteCatalogReader<D extends SqliteOrmDriver = SqliteOrmDriver> extends CatalogReader<D> {
  public async tableInfo(name: string, schema?: string): Promise<IColumnDescriptor[]> {
    // The map is cached by `Orm.registerDefaultConverters()`; a driver used without a booted Orm ( a bare
    // MigrationRunner's `ensureStorage()` probe, a driver resolved on its own ) has none. An empty map degrades as an
    // unrecognised column type does: `DefaultValue` keeps the raw `dflt_value`.
    const converters = this.driver.Container.get(ORM_DB_VALUE_CONVERTERS) ?? new Map<string, Class<ValueConverter>>();

    const tblInfo = (await this.isAttached(schema)) ? ((await this.driver.executeOnDb(`${pragmaOf('table_info', name, schema)};`, [], QueryContext.Select)) as ITableInfo[]) : [];

    if (!tblInfo || !Array.isArray(tblInfo) || tblInfo.length === 0) {
      return null as unknown as IColumnDescriptor[];
    }

    // only a single-column unique index makes its column unique on its own: onDuplicate() turns
    // Unique columns into the conflict target, which must match one index exactly
    const indexes = await this.readIndexes(name, schema);
    const uIndices = indexes.filter((i) => i.unique === 1 && i.columns.length === 1).map((i) => i.columns[0]);
    // The unique indexes an upsert's ON CONFLICT can name: not the key's, not partial, every part a column.
    const targets = indexes.filter((i) => i.unique === 1 && i.origin !== 'pk' && i.partial === 0 && i.columns.every((c) => typeof c === 'string'));

    const foreignKeys = await this.readForeignKeys(name, schema);

    // PRAGMA table_info reports `pk` as the 1-BASED POSITION within the primary key, not a
    // boolean. Every column with pk > 0 is part of the key.
    const pkColumnCount = tblInfo.filter((r) => r.pk > 0).length;
    // Every primary key but the rowid alias has an index of origin `pk`: the automatic index of a rowid table
    // (INTEGER PRIMARY KEY DESC, any other type, a composite key) or the key of a WITHOUT ROWID table.
    const rowidAlias = pkColumnCount === 1 && !indexes.some((i) => i.origin === 'pk');

    return tblInfo.map((r: ITableInfo) => {
      const fk = foreignKeys.find((i) => i.from === r.name);
      const converter = converters.get(r.type.toLocaleLowerCase());
      const value = parseSqliteDefault(r.dflt_value);
      const unique = uIndices.includes(r.name);
      const uniqueConstraints = targets.filter((t) => t.columns.includes(r.name)).map((t) => t.name);
      return {
        Type: r.type,
        MaxLength: -1,
        Comment: '',
        DefaultValue: converter && value !== null && !(value instanceof RawQuery) ? this.driver.Container.resolve<ValueConverter>(converter).fromDB(value) : value,
        NativeType: r.type,
        Unsigned: false,
        Nullable: r.notnull === 0,
        PrimaryKey: r.pk > 0,
        Uuid: false,
        Ignore: false,
        IsForeignKey: fk !== undefined,
        Aggregate: false,
        Virtual: false,
        ForeignKeyDescription: fk
          ? {
              From: fk.from,
              Table: fk.table,
              To: fk.to,
            }
          : null,
        AutoIncrement: rowidAlias && r.pk === 1,
        Name: r.name,
        Converter: null,
        Schema: schema ? schema : this.driver.Options.Database,
        Unique: unique,
        ...(unique || uniqueConstraints.length > 0 ? { UniqueConstraints: uniqueConstraints } : {}),
      };
    });
  }

  public async tableIndexes(name: string, schema?: string): Promise<LiveIndex[]> {
    if (!(await this.isAttached(schema))) return [];

    // PRAGMA index_info names an expression part null; it is left out, as the other drivers leave it out.
    const indexes: LiveIndex[] = (await this.readIndexes(name, schema)).map((i) => {
      const columns = i.columns.filter((c) => typeof c === 'string');
      return { name: i.name, columns, unique: i.unique === 1, primary: i.origin === 'pk', ...(columns.length < i.columns.length ? { inexact: true } : {}) };
    });

    if (!indexes.some((i) => i.primary)) {
      // An INTEGER PRIMARY KEY is the rowid itself and has no index of its own to list.
      const info = (await this.driver.executeOnDb(pragmaOf('table_info', name, schema), [], QueryContext.Select)) as ITableInfo[];
      const key = info.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name);
      if (key.length > 0) {
        indexes.push({ name: 'PRIMARY', columns: key, unique: true, primary: true });
      }
    }

    return indexes.sort(compareByName);
  }

  public async tableForeignKeys(name: string, schema?: string): Promise<LiveForeignKey[]> {
    if (!(await this.isAttached(schema))) return [];

    const keys = [...(await this.readForeignKeys(name, schema))].sort((a, b) => a.id - b.id || a.seq - b.seq);

    return keys.map((fk) => ({
      // sqlite keeps no constraint name in its catalog
      name: `fk_${name}_${fk.id}`,
      column: fk.from,
      table: fk.table,
      references: fk.to,
      onDelete: referentialRule(fk.on_delete),
      onUpdate: referentialRule(fk.on_update),
    }));
  }

  public foreignKeysEnforced(): Promise<boolean> {
    return this.driver.foreignKeysEnforced();
  }

  // A database attached after the Orm booted is unknown while it reflects its models; a qualified pragma fails on it.
  private async isAttached(schema?: string): Promise<boolean> {
    return !schema || (await this.driver.schema().schemaExists(schema));
  }

  /** PRAGMA index_list with each index's columns in key order. */
  private async readIndexes(name: string, schema?: string): Promise<Array<IIndexInfoList & { columns: string[] }>> {
    const list = (await this.driver.executeOnDb(pragmaOf('index_list', name, schema), [], QueryContext.Select)) as IIndexInfoList[];
    const indexes: Array<IIndexInfoList & { columns: string[] }> = [];

    for (const index of list) {
      const info = (await this.driver.executeOnDb(pragmaOf('index_info', index.name, schema), [], QueryContext.Select)) as IIndexInfo[];
      indexes.push({ ...index, columns: [...info].sort((a, b) => a.seqno - b.seqno).map((c) => c.name) });
    }

    return indexes;
  }

  private async readForeignKeys(name: string, schema?: string): Promise<IForeignKeyList[]> {
    return (await this.driver.executeOnDb(pragmaOf('foreign_key_list', name, schema), [], QueryContext.Select)) as IForeignKeyList[];
  }
}
