import { NewInstance } from '@spinajs/di';
import { CatalogReader, groupIndexColumns, QueryContext, referentialRule } from '@spinajs/orm';
import type { IColumnDescriptor, LiveForeignKey, LiveIndex } from '@spinajs/orm';
import { columnDefault } from './column-default.js';
import type { MsSqlOrmDriver } from './index.js';
import { firstRowValue, otherCatalog, schemaPredicate } from './statements.js';
import type { IIndexInfo, ITableColumnInfo } from './types.js';

@NewInstance()
export class MsSqlCatalogReader<D extends MsSqlOrmDriver = MsSqlOrmDriver> extends CatalogReader<D> {
  /**
   * The prefix of the catalog views of `catalog`: none for the connection's own database, `[catalog].` for another
   * database of the server, null for a database that does not exist.
   */
  private async catalogPrefix(catalog: string | undefined): Promise<string | null> {
    const quoted = otherCatalog(catalog, this.driver.Options.Database);
    if (quoted === undefined) return '';

    const found: unknown = await this.driver.executeOnDb('SELECT DB_ID(?) AS id', [catalog], QueryContext.Select);
    return typeof firstRowValue(found, 'id') === 'number' ? `${quoted}.` : null;
  }

  /**
   * @param schema - the database (`TABLE_CATALOG`), which is what the ORM passes; the SQL Server schema comes from `Options.Schema`
   */
  public async tableInfo(name: string, schema?: string): Promise<IColumnDescriptor[]> {
    const prefix = await this.catalogPrefix(schema);
    const tableSchema = schemaPredicate(this.driver.Options);
    const catalogFilter = schema && !prefix;
    const filter = `${catalogFilter ? ' AND TABLE_CATALOG=?' : ''}${tableSchema.sql}`;
    const filterBindings = [name, ...(catalogFilter ? [schema] : []), ...tableSchema.bindings];
    // COLUMNPROPERTY reads the session's database only
    const identity = prefix
      ? `(SELECT CAST(sc.is_identity AS INT) FROM ${prefix}sys.columns sc JOIN ${prefix}sys.objects so ON so.object_id = sc.object_id JOIN ${prefix}sys.schemas ss ON ss.schema_id = so.schema_id WHERE so.name = TABLE_NAME AND ss.name = TABLE_SCHEMA AND sc.name = COLUMN_NAME)`
      : "COLUMNPROPERTY(OBJECT_ID(QUOTENAME(TABLE_SCHEMA) + '.' + QUOTENAME(TABLE_NAME)), COLUMN_NAME, 'IsIdentity')";

    const tblInfo = prefix === null ? [] : ((await this.driver.executeOnDb(`SELECT *, ${identity} AS IS_IDENTITY FROM ${prefix}INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME=?${filter} ORDER BY ORDINAL_POSITION`, filterBindings, QueryContext.Select)) as ITableColumnInfo[]);

    if (!tblInfo || !Array.isArray(tblInfo) || tblInfo.length === 0 || prefix === null) {
      return null as unknown as IColumnDescriptor[];
    }

    const indexList = (await this.driver.executeOnDb(
      `SELECT C.COLUMN_NAME,T.CONSTRAINT_TYPE FROM ${prefix}INFORMATION_SCHEMA.TABLE_CONSTRAINTS T JOIN ${prefix}INFORMATION_SCHEMA.CONSTRAINT_COLUMN_USAGE C ON C.CONSTRAINT_NAME=T.CONSTRAINT_NAME AND C.CONSTRAINT_SCHEMA=T.CONSTRAINT_SCHEMA WHERE C.TABLE_NAME=?${filter.replace(/TABLE_/g, 'C.TABLE_')}`,
      filterBindings,
      QueryContext.Select,
    )) as IIndexInfo[];

    // A filtered or disabled index does not keep the whole table unique, so a MERGE on its columns could match several
    // rows. Only the key columns: INCLUDE columns are not part of what the index keeps unique. The schema is filtered
    // as the columns above are (any schema without Options.Schema), not as tableIndexes() does (dbo): the indexes must
    // belong to the table whose columns were read.
    const targets = (await this.driver.executeOnDb(
      `SELECT i.name AS index_name, c.name AS column_name
       FROM ${prefix}sys.indexes i
       JOIN ${prefix}sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
       JOIN ${prefix}sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
       JOIN ${prefix}sys.tables t ON t.object_id = i.object_id
       JOIN ${prefix}sys.schemas s ON s.schema_id = t.schema_id
       WHERE t.name = ?${tableSchema.bindings.length > 0 ? ' AND s.name = ?' : ''} AND i.is_unique = 1 AND i.is_primary_key = 0 AND i.has_filter = 0 AND i.is_disabled = 0 AND i.is_hypothetical = 0 AND ic.is_included_column = 0`,
      [name, ...tableSchema.bindings],
      QueryContext.Select,
    )) as Array<{ index_name: string; column_name: string }>;

    return tblInfo.map((r: ITableColumnInfo) => {
      const isPrimary = indexList.find((c) => c.CONSTRAINT_TYPE === 'PRIMARY KEY' && c.COLUMN_NAME === r.COLUMN_NAME) !== undefined;
      const sUnique = indexList.find((c) => c.CONSTRAINT_TYPE === 'UNIQUE' && c.COLUMN_NAME === r.COLUMN_NAME) !== undefined;
      const uniqueConstraints = targets.filter((t) => t.column_name === r.COLUMN_NAME).map((t) => t.index_name);
      return {
        Type: r.DATA_TYPE,
        MaxLength: r.CHARACTER_MAXIMUM_LENGTH ?? -1,
        Comment: '',
        DefaultValue: columnDefault(r.COLUMN_DEFAULT, r.DATA_TYPE),
        NativeType: r.DATA_TYPE,
        Unsigned: false,
        Nullable: r.IS_NULLABLE === 'YES',
        Virtual: false,
        PrimaryKey: isPrimary,
        Uuid: false,
        Ignore: false,
        IsForeignKey: false,
        ForeignKeyDescription: null,
        Aggregate: false,
        AutoIncrement: r.IS_IDENTITY === 1,
        Name: r.COLUMN_NAME,
        Converter: null,
        Schema: schema ? schema : this.driver.Options.Database,
        Unique: sUnique,
        ...(sUnique || uniqueConstraints.length > 0 ? { UniqueConstraints: uniqueConstraints } : {}),
      };
    });
  }

  /** @param schema - the database ( catalog ), as `tableInfo` takes it */
  public async tableIndexes(name: string, schema?: string): Promise<LiveIndex[]> {
    const prefix = await this.catalogPrefix(schema);
    if (prefix === null) return [];

    const rows = (await this.driver.executeOnDb(
      `SELECT i.name AS name, c.name AS col, i.is_unique AS is_unique, i.is_primary_key AS is_primary
       FROM ${prefix}sys.indexes i
       JOIN ${prefix}sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
       JOIN ${prefix}sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
       JOIN ${prefix}sys.tables t ON t.object_id = i.object_id
       JOIN ${prefix}sys.schemas s ON s.schema_id = t.schema_id
       WHERE t.name = ? AND s.name = ? AND i.type > 0 AND ic.is_included_column = 0
       ORDER BY i.name, ic.key_ordinal`,
      [name, this.driver.tableSchemaName()],
      QueryContext.Select,
    )) as Array<{ name: string; col: string; is_unique: boolean; is_primary: boolean }>;

    return groupIndexColumns(rows.map((r) => ({ name: r.name, column: r.col, unique: Boolean(r.is_unique), primary: Boolean(r.is_primary) })));
  }

  /** @param schema - the database ( catalog ), as `tableInfo` takes it */
  public async tableForeignKeys(name: string, schema?: string): Promise<LiveForeignKey[]> {
    const prefix = await this.catalogPrefix(schema);
    if (prefix === null) return [];

    const rows = (await this.driver.executeOnDb(
      `SELECT fk.name AS name, pc.name AS col, rt.name AS ref_table, rc.name AS ref_col, fk.delete_referential_action_desc AS on_delete, fk.update_referential_action_desc AS on_update
       FROM ${prefix}sys.foreign_keys fk
       JOIN ${prefix}sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
       JOIN ${prefix}sys.tables t ON t.object_id = fk.parent_object_id
       JOIN ${prefix}sys.schemas s ON s.schema_id = t.schema_id
       JOIN ${prefix}sys.columns pc ON pc.object_id = fkc.parent_object_id AND pc.column_id = fkc.parent_column_id
       JOIN ${prefix}sys.tables rt ON rt.object_id = fkc.referenced_object_id
       JOIN ${prefix}sys.columns rc ON rc.object_id = fkc.referenced_object_id AND rc.column_id = fkc.referenced_column_id
       WHERE t.name = ? AND s.name = ?
       ORDER BY fk.name, fkc.constraint_column_id`,
      [name, this.driver.tableSchemaName()],
      QueryContext.Select,
    )) as Array<{ name: string; col: string; ref_table: string; ref_col: string; on_delete: string; on_update: string }>;

    return rows.map((r) => ({ name: r.name, column: r.col, table: r.ref_table, references: r.ref_col, onDelete: referentialRule(r.on_delete), onUpdate: referentialRule(r.on_update) }));
  }
}
