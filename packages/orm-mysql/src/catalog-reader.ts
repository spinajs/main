import { NewInstance } from '@spinajs/di';
import { CatalogReader, groupIndexColumns, OrmException, QueryContext, RawQuery, referentialRule } from '@spinajs/orm';
import type { IColumnDescriptor, LiveForeignKey, LiveIndex } from '@spinajs/orm';
import type { MySqlOrmDriver } from './index.js';
import type { IIndexInfo, ITableColumnInfo, ITableTypeInfo } from './types.js';

/**
 * Numeric column types whose DEFAULT is a plain literal, so it can be read back as a number.
 *
 * DECIMAL and NUMERIC are deliberately absent: mysql2 hands their VALUES back as strings
 * ( `decimalNumbers` off - above 2^53 a float loses exactly the precision DECIMAL exists to keep ),
 * so parsing only their DEFAULT would make an unset column a number while every column read from a
 * row stays text - a rarer and worse inconsistency than the one this fixes.
 */
const MYSQL_NUMERIC_DEFAULT_TYPES = new Set(['tinyint', 'smallint', 'mediumint', 'int', 'integer', 'bigint', 'float', 'double']);

const INSTANT_TYPES = new Set(['datetime', 'timestamp']);
const CURRENT_TIME = /^current_timestamp(\(\d*\))?$/i;

/**
 * A column's DEFAULT, as the type of the column it belongs to.
 *
 * `INFORMATION_SCHEMA.COLUMNS.COLUMN_DEFAULT` is itself a TEXT column, so MySQL reports the default
 * of `kickback FLOAT NOT NULL DEFAULT 0` as the string `'0'`, exactly like it reports the default of
 * a VARCHAR. `ModelBase.setDefaults()` copies that value straight onto a new model, and nothing
 * downstream re-types it: a column with a value converter is rescued on the way out ( `@Bool()` ),
 * one without is not. A freshly constructed model therefore answered `kickback: "0"` where its own
 * published schema - built from the column TYPE, which is right - says `number`, and a generated
 * client rejected the 201 whose row had been written perfectly well.
 *
 * An expression ( `CURRENT_TIMESTAMP`, `uuid()` ) is a value in no type: it becomes a `RawQuery`, which a new model
 * leaves unset so the insert takes the default. MySQL 8 marks it with `DEFAULT_GENERATED` in `EXTRA`; MySQL 5.7 and
 * MariaDB do not, there only the current time of a DATETIME or TIMESTAMP column is recognised.
 */
export function parseColumnDefault(raw: string | null | undefined, dataType: string, extra = ''): unknown {
  if (raw === null || raw === undefined) {
    return raw;
  }

  if (INSTANT_TYPES.has(dataType?.toLowerCase()) && CURRENT_TIME.test(raw)) {
    return RawQuery.create(raw);
  }

  // The server reports an expression with its quotes and backslashes escaped ( `_utf8mb4\'abc\'` ), a literal as it is,
  // and leaves out the parentheses a column definition needs.
  if (extra.includes('DEFAULT_GENERATED')) {
    return RawQuery.create(`(${raw.replace(/\\(.)/gs, '$1')})`);
  }

  if (!MYSQL_NUMERIC_DEFAULT_TYPES.has(dataType?.toLowerCase())) {
    return raw;
  }

  // `Number('')` is 0 and `Number('CURRENT_TIMESTAMP')` is NaN - neither is a default anyone wrote,
  // so both keep the raw text rather than inventing a number for it
  const parsed = Number(raw);

  return raw.trim() !== '' && Number.isFinite(parsed) ? parsed : raw;
}

// MySQL also gives a length for binary(16), where a uuid is written as 36 characters, and for text, which has no declared one.
const BOUNDED_TEXT_TYPES = new Set(['char', 'varchar']);

@NewInstance()
export class MySqlCatalogReader<D extends MySqlOrmDriver = MySqlOrmDriver> extends CatalogReader<D> {
  public async tableInfo(name: string, schema?: string): Promise<IColumnDescriptor[]> {
    const dbSchema = schema ?? this.driver.Options.Database;

    if (!dbSchema) {
      throw new OrmException(`Cannot read table info for '${name}': no schema/database configured for this connection ( pass a schema or set Options.Database )`);
    }

    // backtick-quote an identifier, escaping embedded backticks by doubling them
    const escapeId = (id: string) => '`' + String(id).replace(/`/g, '``') + '`';

    // ORDER BY ORDINAL_POSITION is not decoration. Without it MySQL is free to return the rows
    // in any order — and does: the same table came back as (Code, TenantId) in one run and
    // (TenantId, Code) in the next. Column order is part of what a table descriptor means, so
    // it has to be the table's own order, not whatever the optimizer produced this time.
    const tblInfo = (await this.driver.executeOnDb(`SELECT * FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME=? AND TABLE_SCHEMA=? ORDER BY ORDINAL_POSITION`, [name, dbSchema], QueryContext.Select)) as ITableColumnInfo;
    const isView = (await this.driver.executeOnDb(`SHOW FULL TABLES FROM ${escapeId(dbSchema)} WHERE ${escapeId(`Tables_in_${dbSchema}`)}=?`, [name], QueryContext.Select)) as ITableTypeInfo[];
    let indexInfo: IIndexInfo[] = [];

    if (!isView || isView.length === 0) {
      this.driver.Log.trace({ schema: dbSchema, table: name }, 'Table ${schema}.${table} does not exist.');
      return null as unknown as IColumnDescriptor[];
    }

    if (!tblInfo || !Array.isArray(tblInfo) || tblInfo.length === 0) {
      this.driver.Log.trace({ schema: dbSchema, table: name }, 'Table ${schema}.${table} does not have any columns.');
      return null as unknown as IColumnDescriptor[];
    }

    if (isView && isView[0].Table_type === 'VIEW') {
      this.driver.Log.trace({ schema: dbSchema, table: name }, 'Table ${schema}.${table} is a VIEW and dont have indexes set.');
    } else {
      indexInfo = (await this.driver.executeOnDb(`SHOW INDEXES FROM ${escapeId(name)} FROM ${escapeId(dbSchema)}`, [], QueryContext.Select)) as IIndexInfo[];
    }

    return tblInfo.map((r: ITableColumnInfo) => {
      const isPrimary = indexInfo.find((c) => c.Key_name === 'PRIMARY' && c.Column_name === r.COLUMN_NAME) !== undefined;
      const sUnique = indexInfo.find((c) => c.Non_unique === 0 && c.Column_name === r.COLUMN_NAME) !== undefined;
      return {
        Type: r.DATA_TYPE,
        MaxLength: BOUNDED_TEXT_TYPES.has(r.DATA_TYPE) ? Number(r.CHARACTER_MAXIMUM_LENGTH) : -1,
        Comment: r.COLUMN_COMMENT,
        DefaultValue: parseColumnDefault(r.COLUMN_DEFAULT, r.DATA_TYPE, r.EXTRA),
        NativeType: r.DATA_TYPE,
        // anchored: the members of an enum are part of COLUMN_TYPE
        Unsigned: /^\w+(\([\d,]+\))? unsigned/.test(r.COLUMN_TYPE),
        Nullable: r.IS_NULLABLE === 'YES',
        PrimaryKey: isPrimary,
        Uuid: false,
        Ignore: false,
        IsForeignKey: false,
        Virtual: false,
        ForeignKeyDescription: null,
        AutoIncrement: r.EXTRA.includes('auto_increment'),
        Name: r.COLUMN_NAME,
        Aggregate: false,
        Converter: null,
        Schema: schema ? schema : this.driver.Options.Database,
        Unique: sUnique,
      };
    });
  }

  public async tableIndexes(name: string, schema?: string): Promise<LiveIndex[]> {
    const rows = (await this.driver.executeOnDb(
      `SELECT INDEX_NAME AS name, COLUMN_NAME AS col, NON_UNIQUE AS non_unique, SUB_PART AS sub_part
       FROM INFORMATION_SCHEMA.STATISTICS
       WHERE TABLE_NAME = ? AND TABLE_SCHEMA = ?
       ORDER BY INDEX_NAME, SEQ_IN_INDEX`,
      [name, this.introspectedSchema(schema)],
      QueryContext.Select,
    )) as Array<{ name: string; col: string | null; non_unique: number | string; sub_part: number | string | null }>;

    // A functional index part has no column name; SUB_PART is the length of a prefix part.
    return groupIndexColumns(rows.map((r) => ({ name: r.name, column: r.col, unique: Number(r.non_unique) === 0, primary: r.name === 'PRIMARY', prefix: r.sub_part !== null })));
  }

  public async tableForeignKeys(name: string, schema?: string): Promise<LiveForeignKey[]> {
    const rows = (await this.driver.executeOnDb(
      `SELECT k.CONSTRAINT_NAME AS name, k.COLUMN_NAME AS col, k.REFERENCED_TABLE_NAME AS ref_table, k.REFERENCED_COLUMN_NAME AS ref_col, r.DELETE_RULE AS on_delete, r.UPDATE_RULE AS on_update
       FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE k
       JOIN INFORMATION_SCHEMA.REFERENTIAL_CONSTRAINTS r ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
       WHERE k.TABLE_NAME = ? AND k.TABLE_SCHEMA = ? AND k.REFERENCED_TABLE_NAME IS NOT NULL
       ORDER BY k.CONSTRAINT_NAME, k.ORDINAL_POSITION`,
      [name, this.introspectedSchema(schema)],
      QueryContext.Select,
    )) as Array<{ name: string; col: string; ref_table: string; ref_col: string; on_delete: string; on_update: string }>;

    return rows.map((r) => ({ name: r.name, column: r.col, table: r.ref_table, references: r.ref_col, onDelete: referentialRule(r.on_delete), onUpdate: referentialRule(r.on_update) }));
  }

  private introspectedSchema(schema?: string): string {
    const dbSchema = schema ?? this.driver.Options.Database;
    if (!dbSchema) {
      throw new OrmException('Cannot read indexes or foreign keys: no schema/database configured for this connection ( pass a schema or set Options.Database )');
    }
    return dbSchema;
  }
}
