import { NewInstance } from '@spinajs/di';
import { CatalogReader, groupIndexColumns, QueryContext, RawQuery } from '@spinajs/orm';
import type { IColumnDescriptor, LiveForeignKey, LiveIndex } from '@spinajs/orm';
import type { PostgresOrmDriver } from './index.js';
import { hasSearchPathList, searchPathOf } from './search-path.js';
import type { IConstraintInfo, ITableColumnInfo } from './types.js';

const QUOTED_LITERAL_DEFAULT = /^'((?:[^']|'')*)'::[a-z0-9_ ."]+$/i;
const NUMERIC_LITERAL_DEFAULT = /^\(?-?\d+(\.\d+)?\)?$/;

/**
 * `column_default` is SQL text, and a new model copies `DefaultValue` into its properties.
 * Scalar literals become values of the column type (int8/numeric stay strings, as node-postgres
 * reads them); anything else is an expression only the server can evaluate, so it stays a
 * RawQuery and the insert leaves the column to the server default.
 */
export function parseColumnDefault(raw: string | null | undefined, udtName: string): unknown {
  if (raw === null || raw === undefined || /^NULL(::.+)?$/i.test(raw)) {
    return null;
  }

  const quoted = QUOTED_LITERAL_DEFAULT.exec(raw);
  const text = quoted ? quoted[1].replace(/''/g, "'") : NUMERIC_LITERAL_DEFAULT.test(raw) ? raw.replace(/[()]/g, '') : /^(true|false)$/i.test(raw) ? raw.toLowerCase() : undefined;

  return text === undefined ? RawQuery.create(raw) : typedLiteralDefault(text, udtName, raw);
}

function typedLiteralDefault(text: string, udtName: string, raw: string): unknown {
  switch (udtName) {
    case 'varchar':
    case 'bpchar':
    case 'text':
    case 'int8':
    case 'numeric':
      return text;
    case 'int2':
    case 'int4':
    case 'float4':
    case 'float8':
      return Number(text);
    case 'bool':
      return text === 'true' || text === 't';
    default:
      return RawQuery.create(raw);
  }
}

// pg_constraint.confdeltype / confupdtype
const PG_REFERENTIAL_ACTIONS: ReadonlyMap<string, string> = new Map([
  ['a', 'NO ACTION'],
  ['r', 'RESTRICT'],
  ['c', 'CASCADE'],
  ['n', 'SET NULL'],
  ['d', 'SET DEFAULT'],
]);

@NewInstance()
export class PostgresCatalogReader<D extends PostgresOrmDriver = PostgresOrmDriver> extends CatalogReader<D> {
  public async tableInfo(name: string, schema?: string): Promise<IColumnDescriptor[]> {
    const dbSchema = await this.tableSchema(name, schema);

    // ORDER BY ordinal_position is not decoration: column order is part of what a table
    // descriptor means, and without it postgres is free to return rows in any order.
    const tblInfo = (await this.driver.executeOnDb(
      `SELECT column_name, data_type, udt_name, is_nullable, column_default, is_identity, character_maximum_length
       FROM information_schema.columns
       WHERE table_name = ? AND table_schema = ?
       ORDER BY ordinal_position`,
      [name, dbSchema],
      QueryContext.Select,
    )) as ITableColumnInfo[];

    if (!tblInfo || !Array.isArray(tblInfo) || tblInfo.length === 0) {
      return null as unknown as IColumnDescriptor[];
    }

    const constraints = (await this.driver.executeOnDb(
      `SELECT tc.constraint_name, kcu.column_name, tc.constraint_type
       FROM information_schema.table_constraints tc
       JOIN information_schema.key_column_usage kcu
         ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema AND kcu.table_name = tc.table_name
       WHERE tc.table_name = ? AND tc.table_schema = ?`,
      [name, dbSchema],
      QueryContext.Select,
    )) as IConstraintInfo[];

    // The unique indexes ON CONFLICT can infer, a UNIQUE constraint's included: valid, not deferrable, no predicate, no
    // expression. Only the key columns: INCLUDE columns follow them in indkey and are not part of the target.
    // indnullsnotdistinct is PostgreSQL 15+; read through to_jsonb, an older server has no such key and the query still runs.
    const targets = (await this.driver.executeOnDb(
      `SELECT i.relname AS index_name, a.attname AS column_name, (to_jsonb(ix) ->> 'indnullsnotdistinct')::boolean IS TRUE AS nulls_not_distinct
       FROM pg_index ix
       JOIN pg_class t ON t.oid = ix.indrelid
       JOIN pg_namespace ns ON ns.oid = t.relnamespace
       JOIN pg_class i ON i.oid = ix.indexrelid
       JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ANY ((ix.indkey::int2[])[0:ix.indnkeyatts - 1])
       WHERE ix.indisunique AND NOT ix.indisprimary AND ix.indisvalid AND ix.indimmediate AND ix.indpred IS NULL AND ix.indexprs IS NULL
         AND t.relname = ? AND ns.nspname = ?`,
      [name, dbSchema],
      QueryContext.Select,
    )) as Array<{ index_name: string; column_name: string; nulls_not_distinct: boolean }>;

    return tblInfo.map((r: ITableColumnInfo) => {
      const isPrimary = constraints.find((c) => c.constraint_type === 'PRIMARY KEY' && c.column_name === r.column_name) !== undefined;
      const isUnique = constraints.some((c) => c.constraint_type === 'UNIQUE' && c.column_name === r.column_name);
      const uniqueConstraints = targets.filter((t) => t.column_name === r.column_name).map((t) => t.index_name);
      const nullsNotDistinct = targets.filter((t) => t.column_name === r.column_name && t.nulls_not_distinct).map((t) => t.index_name);

      return {
        // udt_name is the concrete type ( int4, varchar, numeric ); data_type spells the
        // standard name ( "character varying" ) that nothing downstream recognises.
        Type: r.udt_name,
        // null for every type but bounded character types; -1 is what the other drivers report for "no length"
        MaxLength: r.character_maximum_length ?? -1,
        Comment: '',
        DefaultValue: parseColumnDefault(r.column_default, r.udt_name),
        NativeType: r.udt_name,
        Unsigned: false,
        Nullable: r.is_nullable === 'YES',
        PrimaryKey: isPrimary,
        Uuid: false,
        Ignore: false,
        IsForeignKey: false,
        Virtual: false,
        ForeignKeyDescription: null,
        // identity is postgres 10+; nextval() in the default is the legacy SERIAL spelling
        AutoIncrement: r.is_identity === 'YES' || (r.column_default ?? '').startsWith('nextval('),
        Name: r.column_name,
        Aggregate: false,
        Converter: null,
        Schema: dbSchema,
        // A primary key IS a unique constraint.
        Unique: isUnique || isPrimary,
        ...(isUnique || uniqueConstraints.length > 0 ? { UniqueConstraints: uniqueConstraints } : {}),
        ...(nullsNotDistinct.length > 0 ? { NullsNotDistinct: nullsNotDistinct } : {}),
      };
    });
  }

  /**
   * The schema a table lookup reads. Callers written against mysql semantics ( orm's model bootstrap among them ) pass
   * `Options.Database` as the schema, where database and schema are the same word. In postgres they are not: this
   * connection IS the database, so our own database name means "the default scope", not a schema called so. Without
   * this every model descriptor came back empty and inserts failed with "invalid column count".
   */
  private schemaOf(schema?: string): string {
    const requested = schema && schema !== this.driver.Options.Database ? schema : undefined;
    return requested ?? searchPathOf(this.driver.Options)?.[0] ?? 'public';
  }

  /**
   * The schema an unqualified `name` resolves to here. With a list as search path that is the first schema of the
   * path that has the table; the session resolves it, so the answer is the one a statement gets.
   */
  private async tableSchema(name: string, schema?: string): Promise<string> {
    const fixed = this.schemaOf(schema);
    if (!hasSearchPathList(this.driver.Options) || (schema !== undefined && schema !== '' && schema !== this.driver.Options.Database)) {
      return fixed;
    }

    const rows = (await this.driver.executeOnDb('SELECT n.nspname AS schema FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.oid = to_regclass(quote_ident(?))', [name], QueryContext.Select)) as Array<{ schema: string }>;
    return rows[0]?.schema ?? fixed;
  }

  public async tableIndexes(name: string, schema?: string): Promise<LiveIndex[]> {
    const dbSchema = await this.tableSchema(name, schema);
    // An expression column of an index has attnum 0 and no pg_attribute row: it comes back with a null column.
    const rows = (await this.driver.executeOnDb(
      `SELECT i.relname AS name, a.attname AS col, ix.indisunique AS is_unique, ix.indisprimary AS is_primary,
         (to_jsonb(ix) ->> 'indnullsnotdistinct')::boolean IS TRUE AS nulls_not_distinct
       FROM pg_index ix
       JOIN pg_class t ON t.oid = ix.indrelid
       JOIN pg_namespace ns ON ns.oid = t.relnamespace
       JOIN pg_class i ON i.oid = ix.indexrelid
       CROSS JOIN LATERAL unnest(ix.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
       LEFT JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum AND k.attnum > 0
       WHERE t.relname = ? AND ns.nspname = ?
       ORDER BY i.relname, k.ord`,
      [name, dbSchema],
      QueryContext.Select,
    )) as Array<{ name: string; col: string | null; is_unique: boolean; is_primary: boolean; nulls_not_distinct: boolean }>;

    return groupIndexColumns(rows.map((r) => ({ name: r.name, column: r.col, unique: r.is_unique, primary: r.is_primary, nullsNotDistinct: r.nulls_not_distinct })));
  }

  public async tableForeignKeys(name: string, schema?: string): Promise<LiveForeignKey[]> {
    const dbSchema = await this.tableSchema(name, schema);
    // pg_constraint pairs the columns of a composite key by position; information_schema cannot.
    const rows = (await this.driver.executeOnDb(
      `SELECT c.conname AS name, a.attname AS col, rt.relname AS ref_table, ra.attname AS ref_col, c.confdeltype AS on_delete, c.confupdtype AS on_update
       FROM pg_constraint c
       JOIN pg_class t ON t.oid = c.conrelid
       JOIN pg_namespace ns ON ns.oid = t.relnamespace
       JOIN pg_class rt ON rt.oid = c.confrelid
       CROSS JOIN LATERAL unnest(c.conkey, c.confkey) WITH ORDINALITY AS k(attnum, refnum, ord)
       JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
       JOIN pg_attribute ra ON ra.attrelid = c.confrelid AND ra.attnum = k.refnum
       WHERE c.contype = 'f' AND t.relname = ? AND ns.nspname = ?
       ORDER BY c.conname, k.ord`,
      [name, dbSchema],
      QueryContext.Select,
    )) as Array<{ name: string; col: string; ref_table: string; ref_col: string; on_delete: string; on_update: string }>;

    return rows.map((r) => ({ name: r.name, column: r.col, table: r.ref_table, references: r.ref_col, onDelete: PG_REFERENTIAL_ACTIONS.get(r.on_delete), onUpdate: PG_REFERENTIAL_ACTIONS.get(r.on_update) }));
  }
}
