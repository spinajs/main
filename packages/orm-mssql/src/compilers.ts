import { Autoinject, Container, IContainer, Inject, NewInstance } from '@spinajs/di';
import { MethodNotImplemented, NotSupported } from '@spinajs/exceptions';
import { TableExistsCompiler, TableExistsQueryBuilder, ICompilerOutput, ColumnQueryCompiler, ForeignKeyQueryCompiler, ColumnQueryBuilder, TableAliasCompiler, IQueryBuilder, ColumnStatement, RawQuery, InsertQueryBuilder, OrmException, IdentifierQuoter, CreateDatabaseCompiler, CreateDatabaseQueryBuilder, DropDatabaseCompiler, DropDatabaseQueryBuilder, CreateViewQueryBuilder, IOrderByBuilder, IWithRecursiveBuilder, AlterColumnQueryBuilder, AlterColumnQueryCompiler, ColumnAlterationType, TableCloneQueryCompiler, CloneTableQueryBuilder, SelectQueryBuilder, SchemaExistsCompiler, SchemaExistsQueryBuilder, TablesInCompiler, TablesInQueryBuilder } from '@spinajs/orm';
import type { IColumnDescriptor } from '@spinajs/orm';
import { SqlColumnQueryCompiler, SqlDeleteQueryCompiler, SqlSelectQueryCompiler, SqlInsertQueryCompiler, SqlLimitQueryCompiler, SqlOrderByQueryCompiler, SqlTableQueryCompiler, SqlOnDuplicateQueryCompiler, assertCharsetName, SqlCreateViewQueryCompiler, SqlDefaultValueBuilder, SqlAlterTableQueryCompiler, SqlAlterColumnQueryCompiler, SqlIndexQueryCompiler } from '@spinajs/orm-sql';
import _ from 'lodash';
import { MSSQL_NOW_SQL } from './clock.js';
import { connectionSchema, msSqlTableName, otherCatalog, schemaPredicate } from './statements.js';
import { outputKeys } from './inserted-keys.js';
import { toNamedParameters } from './named-parameters.js';

/** Escapes a T-SQL string literal by doubling embedded single quotes. */
function escapeTsqlLiteral(value: string): string {
  return String(value).replace(/'/g, "''");
}

/**
 * Runs `block`, which sets `@spinajs_inserted` to its count; it stays 0 for a duplicate. 2627 / 2601: duplicate key under a
 * unique constraint / a unique index. ERROR_PROCEDURE() is set when a trigger of the table raised it, which refused the
 * row for another reason than a duplicate of it.
 */
function ignoreDuplicate(block: string): string {
  return `BEGIN TRY ${block} END TRY BEGIN CATCH IF ERROR_NUMBER() NOT IN (2601, 2627) OR ERROR_PROCEDURE() IS NOT NULL BEGIN; THROW; END; END CATCH;`;
}

@NewInstance()
export class MsSqlOnDuplicateQueryCompiler extends SqlOnDuplicateQueryCompiler {

  public compile() {
    const table = this._builder.getParent().Container.resolve(TableAliasCompiler).compile(this._builder.getParent());
    const unique = this._builder.getColumn();

    if (unique.length === 0) {
      throw new OrmException(`no unique columns defined in table ${this._builder.getParent().Table}`);
    }

    const parent = this._builder.getParent() as InsertQueryBuilder;

    // The source and the update read row 0, and WHEN NOT MATCHED THEN INSERT takes one VALUES row. A split insert
    // compiles each statement against this same parent, so its rows are the whole payload.
    if (parent.Values.length !== 1) {
      throw new NotSupported(
        `mssql upsert takes one row per statement, table ${parent.Table} got ${parent.Values.length} rows: MERGE matches and inserts a single source row. Upsert one row per call, inside one transaction() when the rows belong together`,
      );
    }

    const valueMap = (parent.getColumns() as ColumnStatement[]).map((c) => c.Column);
    const valueOf = (column: string): unknown => parent.Values[0][valueMap.indexOf(column)];
    // the row's values are read again here: a RawQuery value is written as its SQL, its bindings in place, as in VALUES
    const sqlOf = (value: unknown): string => (value instanceof RawQuery ? value.Query : '?');
    const bound = (value: unknown): unknown[] => (value instanceof RawQuery ? value.Bindings : [value]);

    const { guard, columns: updates } = this.guardedColumns();
    const q = (c: string) => this.Quoter.quote(c);
    // A guard compares the stored row with the source, so a row of another owner is "updated" to its own values and
    // still comes back through OUTPUT; WHEN MATCHED AND would skip it and report no key.
    const assign = (c: string): string => (guard === undefined ? `${q(c)} = ${sqlOf(valueOf(c))}` : `${q(c)} = CASE WHEN target.${q(guard)} = source.${q(guard)} THEN ${sqlOf(valueOf(c))} ELSE target.${q(c)} END`);
    const columns = updates.map((c: string | RawQuery): string => (_.isString(c) ? assign(c) : c.Query)).join(',');
    const bindings = _.flatMap(updates, (c: string | RawQuery): unknown[] => (_.isString(c) ? bound(valueOf(c)) : (c.Bindings ?? [])));
    const source = guard === undefined || updates.length === 0 || unique.includes(guard) ? unique : [...unique, guard];
    const wBindings = source.flatMap((c) => bound(valueOf(c)));

    // The source is built from the inserted values: selected from the target table it is
    // empty for a new row, and WHEN NOT MATCHED would never fire.
    return {
      bindings: wBindings.concat(bindings),
      expression:
        `MERGE INTO ${table} WITH (HOLDLOCK) AS target ` +
        `USING (SELECT ${source.map((c) => `${sqlOf(valueOf(c))} AS ${q(c)}`).join(', ')}) AS source ` +
        `ON (${unique.map((c) => `target.${q(c)} = source.${q(c)}`).join(' AND ')}) ` +
        (updates.length === 0 ? '' : `WHEN MATCHED THEN UPDATE SET ${columns} `) +
        `WHEN NOT MATCHED THEN `,
    };
  }
}

@NewInstance()
export class MsSqlInsertQueryCompiler extends SqlInsertQueryCompiler {
  protected isDuplicate = false;

  constructor(container: IContainer, builder: InsertQueryBuilder) {
    super(container, builder);

    this.isDuplicate = this._builder.DuplicateQueryBuilder !== null && this._builder.DuplicateQueryBuilder !== undefined;
  }

  public compile() {
    if (this._builder.Replace) {
      throw new OrmException(`mssql insert or replace is not supported`);
    }

    const into = this.into();
    const columns = this.columns();
    const values = this.values();
    const dResult = super.upsort();
    const bindings = dResult.bindings!.concat(values.bindings);
    const keys = outputKeys(this._builder);

    if (keys) {
      const output = ` OUTPUT ${keys.columns.map((c) => `inserted.${this.Quoter.quote(c.Name)}`).join(', ')} INTO @spinajs_keys`;
      // the OUTPUT clause of a MERGE follows its last WHEN clause
      const statement = (out: string) => (this.isDuplicate ? `${dResult.expression}${into} ${columns} ${values.data}${out}` : `${into} ${columns}${out} ${values.data}`);
      // The driver names the first `bindings.length` placeholders @p0.. by position, which are those of the first form. The
      // second form is named here the same way, so both read the values bound once.
      return { bindings, expression: this.keysBatch(statement(output), toNamedParameters(statement(''), bindings.length), keys.columns) };
    }

    const insert = dResult.expression + `${into} ${columns} ${values.data}`;

    // an upsert decides what a conflict does on its own
    if (this.isDuplicate) {
      return { bindings, expression: insert + '; SELECT SCOPE_IDENTITY() as ID;' };
    }

    // The batch reports its own count: the driver's rowsAffected lists the counts of an AFTER trigger's statements first.
    if (!this._builder.Ignore) {
      return { bindings, expression: insert + '; SELECT SCOPE_IDENTITY() as ID, @@ROWCOUNT as INSERTED;' };
    }

    if (this._builder.Values.length > 1) {
      throw new OrmException('mssql insert or ignore takes one row per statement: a duplicate would refuse the other rows too');
    }

    // The batch reports its own count: the driver's rowsAffected[0] would be the count of the DECLARE's assignment, not of the INSERT.
    return {
      bindings,
      expression: `DECLARE @spinajs_inserted INT = 0; ${ignoreDuplicate(`${insert}; SET @spinajs_inserted = @@ROWCOUNT;`)} SELECT CASE WHEN @spinajs_inserted > 0 THEN SCOPE_IDENTITY() END as ID, @spinajs_inserted as INSERTED;`,
    };
  }

  /**
   * `OUTPUT ... INTO` a table variable: a bare `OUTPUT` fails on a table with an enabled trigger (error 334). `OUTPUT` needs
   * SELECT on the key columns, so a login without it runs the statement as before and takes `SCOPE_IDENTITY()` for a
   * one-column identity key. `OUTPUT` shows the row an `INSTEAD OF` trigger was given, not the row it wrote: `KEYS_EXACT`
   * is 1 only when the table is seen to have no such trigger, or the key holds the identity this statement generated,
   * which stays NULL under such a trigger. OBJECTPROPERTY is NULL for a login that cannot see the table's metadata, and
   * for a synonym.
   */
  protected keysBatch(withOutput: string, withoutOutput: string, keys: IColumnDescriptor[]): string {
    const quote = (name: string) => this.Quoter.quote(name);
    const names = keys.map((c) => quote(c.Name));
    // an insert has no alias, so this is the table's qualified name
    const table = escapeTsqlLiteral(this._container.resolve(TableAliasCompiler).compile(this._builder));
    // after a MERGE that updated, SCOPE_IDENTITY() can be the identity of an earlier statement
    const identity = this.isDuplicate ? undefined : keys.find((c) => c.AutoIncrement);
    // an insert into the table variable resets SCOPE_IDENTITY(), so it is read into a variable first
    const capture = 'SELECT @spinajs_inserted = @@ROWCOUNT, @spinajs_identity = SCOPE_IDENTITY();';
    const identityKey = identity && keys.length === 1 ? ` INSERT INTO @spinajs_keys (${quote(identity.Name)}) SELECT @spinajs_identity WHERE @spinajs_identity IS NOT NULL;` : '';
    const readable = keys.map((c) => `HAS_PERMS_BY_NAME(N'${table}', 'OBJECT', 'SELECT', N'${escapeTsqlLiteral(c.Name)}', 'COLUMN') = 1`).join(' AND ');
    const write = `IF ${readable} BEGIN ${withOutput}; ${capture} END ELSE BEGIN ${withoutOutput}; ${capture}${identityKey} END;`;
    const database = this._builder.Database ? `DB_NAME() = N'${escapeTsqlLiteral(this._builder.Database)}' AND ` : '';
    const ownIdentity = identity ? ` WHEN EXISTS (SELECT 1 FROM @spinajs_keys WHERE ${quote(identity.Name)} = @spinajs_identity) THEN 1` : '';

    return (
      `DECLARE @spinajs_keys TABLE (${names.map((n) => `${n} sql_variant`).join(', ')}); DECLARE @spinajs_inserted INT = 0; DECLARE @spinajs_identity NUMERIC(38,0); ` +
      `${this._builder.Ignore && !this.isDuplicate ? ignoreDuplicate(write) : write} ` +
      `SELECT ${names.join(', ')} FROM @spinajs_keys; ` +
      `SELECT @spinajs_identity as ID, @spinajs_inserted as INSERTED, CASE WHEN ${database}OBJECTPROPERTY(OBJECT_ID(N'${table}'), 'HasInsteadOfTrigger') = 0 THEN 1${ownIdentity} ELSE 0 END as KEYS_EXACT;`
    );
  }

  protected into() {
    return `INSERT ${this.isDuplicate ? '' : `INTO ${this._container.resolve(TableAliasCompiler).compile(this._builder)}`} `;
  }
}

@NewInstance()
export class MsSqlTableExistsCompiler implements TableExistsCompiler {
  constructor(protected builder: TableExistsQueryBuilder) {
    if (builder === null) {
      throw new Error('table exists query builder cannot be null');
    }
  }

  public compile(): ICompilerOutput {
    const catalog = otherCatalog(this.builder.Database, this.builder.Driver.Options.Database);
    const schema = schemaPredicate(this.builder.Driver.Options);
    if (catalog !== undefined) {
      // a three-part name of a missing database fails at run time; the ELSE keeps one, empty, result set
      return {
        bindings: [this.builder.Database, this.builder.Table, ...schema.bindings],
        expression: `IF DB_ID(?) IS NOT NULL SELECT TOP(1) * FROM ${catalog}.INFORMATION_SCHEMA.COLUMNS where TABLE_NAME=?${schema.sql} ORDER BY TABLE_NAME ELSE SELECT TOP(0) NULL AS TABLE_NAME`,
      };
    }

    const bindings = [this.builder.Table];
    let expression = '';

    if (this.builder.Database) {
      bindings.push(this.builder.Database);
      expression = `SELECT TOP(1) * FROM INFORMATION_SCHEMA.COLUMNS where TABLE_NAME=? AND TABLE_CATALOG=?${schema.sql} ORDER BY TABLE_NAME`;
    } else {
      expression = `SELECT TOP(1) * FROM INFORMATION_SCHEMA.COLUMNS where TABLE_NAME=?${schema.sql} ORDER BY TABLE_NAME`;
    }

    return {
      bindings: [...bindings, ...schema.bindings],
      expression,
    };
  }
}

@NewInstance()
export class MsSqlSchemaExistsCompiler implements SchemaExistsCompiler {
  constructor(protected builder: SchemaExistsQueryBuilder) {}

  public compile(): ICompilerOutput {
    return {
      bindings: [this.builder.Schema],
      expression: `SELECT 1 AS found FROM sys.schemas WHERE name = ?`,
    };
  }
}

// sys.objects.type of a user table and a view
const MSSQL_TABLE_TYPES = ['U', 'V'];

@NewInstance()
export class MsSqlTablesInCompiler implements TablesInCompiler {
  constructor(protected builder: TablesInQueryBuilder) {}

  public compile(): ICompilerOutput {
    const schema = this.builder.Schema;
    return {
      bindings: schema === undefined ? MSSQL_TABLE_TYPES : [...MSSQL_TABLE_TYPES, schema],
      expression: `SELECT o.name AS name FROM sys.objects o JOIN sys.schemas s ON s.schema_id = o.schema_id WHERE o.type IN (${MSSQL_TABLE_TYPES.map(() => '?').join(', ')}) AND o.is_ms_shipped = 0 AND s.name = ${schema === undefined ? 'SCHEMA_NAME()' : '?'}`,
    };
  }
}

/**
 * SQL Server spells database creation differently enough that none of the shared SQL applies:
 * there is no CHARACTER SET ( collation carries both ), no IF NOT EXISTS, and CREATE DATABASE
 * must be the only statement in its batch - so the guarded form goes through EXEC.
 */
@NewInstance()
export class MsSqlCreateDatabaseQueryCompiler extends CreateDatabaseCompiler {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  constructor(protected builder: CreateDatabaseQueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput {
    if (this.builder.Charset) {
      throw new NotSupported('mssql has no CHARACTER SET for a database, use collation() instead');
    }

    const collation = this.builder.Collation ? ` COLLATE ${assertCharsetName(this.builder.Collation, 'collation')}` : '';
    const create = `CREATE DATABASE ${this.Quoter.quote(this.builder.Name)}${collation}`;

    return {
      bindings: [],
      // CREATE DATABASE cannot be nested in an IF, hence the dynamic batch. Both literals
      // are the database name with its single quotes doubled - the T-SQL escaping rule.
      expression: this.builder.Exists ? `IF DB_ID('${escapeTsqlLiteral(this.builder.Name)}') IS NULL EXEC('${escapeTsqlLiteral(create)}')` : create,
    };
  }
}

@NewInstance()
export class MsSqlDropDatabaseQueryCompiler extends DropDatabaseCompiler {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  constructor(protected builder: DropDatabaseQueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput {
    const exists = this.builder.Exists ? ' IF EXISTS' : '';

    return {
      bindings: [],
      expression: `DROP DATABASE${exists} ${this.Quoter.quote(this.builder.Name)}`,
    };
  }
}

@NewInstance()
export class MsSqlLimitCompiler extends SqlLimitQueryCompiler {

  public compile(): ICompilerOutput {
    const limits = this._builder.getLimits();
    const limit = limits.limit ?? 0;
    const offset = Math.max(limits.offset ?? 0, 0);
    const bindings = [];
    let stmt = '';

    if (limit > 0 || offset > 0) {
      // T-SQL rejects OFFSET without ORDER BY; the select compiler writes the sort right before this
      const sorts = (this._builder as unknown as Partial<IOrderByBuilder>).getSorts?.() ?? [];
      if (sorts.length === 0) {
        stmt += ` ORDER BY (SELECT NULL)`;
      }

      stmt += ` OFFSET ? ROWS`;
      bindings.push(offset);
    }

    if (limit > 0) {
      stmt += ` FETCH NEXT ? ROWS ONLY`;
      bindings.push(limit);
    }

    return {
      bindings,
      expression: stmt,
    };
  }
}

@NewInstance()
export class MsSqlOrderByCompiler extends SqlOrderByQueryCompiler {
  public compile(): ICompilerOutput {
    const sorts = this._builder.getSorts();
    let stmt = '';
    const bindings = [] as unknown[];

    if (sorts.length > 0) {
      stmt = ` ORDER BY ${sorts.map((sort) => `${sort.tableAlias ? `${this.Quoter.quote(sort.tableAlias)}.` : ''}${this.Quoter.quote(sort.column)} ${sort.order.toLowerCase() === 'asc' ? 'ASC' : 'DESC'}`).join(', ')}`;
    }

    return {
      bindings,
      expression: stmt,
    };
  }
}

@NewInstance()
export class MsSqlTableQueryCompiler extends SqlTableQueryCompiler {
  public compile(): ICompilerOutput[] {
    const _table = this._table();
    const _columns = this._columns();
    // a unique column already carries an inline UNIQUE from the column compiler
    const _keys = this._foreignKeys();

    return [
      {
        bindings: [],
        expression: `${_table} (${_columns}${_keys ? ',' + _keys : ''})`,
      },
    ];
  }

  protected _columns() {
    return this.builder.Columns.map((c) => {
      const expr = this.container.resolve(ColumnQueryCompiler, [c]).compile().expression;
      if (c.PrimaryKey) {
        return expr + ' PRIMARY KEY';
      }

      return expr;
    }).join(',');
  }

  protected _foreignKeys() {
    return this.builder.ForeignKeys.map((f) => {
      return this.container.resolve(ForeignKeyQueryCompiler, [f]).compile().expression;
    }).join(',');
  }

  protected _table() {
    if (this.builder.Temporary) {
      throw new NotSupported('mssql has no CREATE TEMPORARY TABLE, a temporary table is one whose name starts with #');
    }

    const table = this.container.resolve(TableAliasCompiler).compile(this.builder);
    const create = `CREATE TABLE ${table}`;

    return this.builder.CheckExists ? `IF OBJECT_ID(N'${escapeTsqlLiteral(table)}', N'U') IS NULL ${create}` : create;
  }
}

@NewInstance()
export class MsSqlColumnQueryCompiler extends SqlColumnQueryCompiler {

  constructor(protected builder: ColumnQueryBuilder) {
    super(builder);

    this._statementsMappings.autoincrement = () => `IDENTITY(1,1)`;
    this._statementsMappings.boolean = () => `BIT`;
    this._statementsMappings.json = () => `NVARCHAR(MAX)`;
    // T-SQL has no ENUM / SET; a set is stored delimited, as MsSqlInSetStatement reads it
    this._statementsMappings.enum = () => `NVARCHAR(255)`;
    this._statementsMappings.set = () => `NVARCHAR(255)`;
    // no unsigned integers and no inline column comments; the empty string is dropped from the definition
    this._statementsMappings.unsigned = () => '';
    this._statementsMappings.comment = () => '';
    // VARCHAR turns every character outside the code page of its collation into `?`. NVARCHAR(n) ends at 4000.
    this._statementsMappings.string = (column: ColumnQueryBuilder) => {
      const length = Number(column.Args[0] || 255);
      return `NVARCHAR(${length > 4000 ? 'MAX' : length})`;
    };
    // T-SQL takes a collation name, not a string literal.
    this._statementsMappings.collation = (name: string) => `COLLATE ${assertCharsetName(name, 'collation')}`;
    // TEXT is deprecated and cannot be compared with `=`.
    const unbounded = () => 'NVARCHAR(MAX)';
    this._statementsMappings.text = unbounded;
    this._statementsMappings.tinytext = unbounded;
    this._statementsMappings.mediumtext = unbounded;
    this._statementsMappings.longtext = unbounded;

    // TIMESTAMP is a row version in T-SQL, not a point in time
    this._statementsMappings.dateTime = () => 'DATETIMEOFFSET(3)';
    this._statementsMappings.timestamp = () => 'DATETIMEOFFSET(3)';
  }

  /** T-SQL has no column character set: the collation carries the code page. */
  protected charsetName(): string {
    if (this.builder.Charset) {
      throw new NotSupported('mssql has no CHARACTER SET for a column, use collation() instead');
    }

    return '';
  }

  protected collationName(): string {
    return this.builder.Collation || (this.builder.Exact ? 'Latin1_General_100_BIN2' : '');
  }
}

/**
 * `CURRENT_TIMESTAMP` and `GETDATE()` are the server's local time without an offset; a DATETIMEOFFSET default needs the
 * offset, and a DATE default is the UTC date as on the other dialects.
 */
@NewInstance()
export class MsSqlDefaultValueBuilder<T> extends SqlDefaultValueBuilder<T> {
  public date(): T {
    this.Query = RawQuery.create('CAST(SYSUTCDATETIME() AS DATE)');
    return this.Owner;
  }

  public dateTime(): T {
    this.Query = RawQuery.create(MSSQL_NOW_SQL);
    return this.Owner;
  }
}

/**
 * SQL Server takes a row lock as a table hint after the table, not as a clause after the select. The update lock is held
 * to the end of the transaction, so a row read for an update cannot change before the statement runs.
 */
@NewInstance()
export class MsSqlSelectQueryCompiler extends SqlSelectQueryCompiler {
  protected from(): string {
    const lock = this._builder.RowLock;
    if (lock === undefined) return super.from();
    return `${super.from()} ${lock === 'update' ? 'WITH (UPDLOCK, ROWLOCK)' : 'WITH (REPEATABLEREAD, ROWLOCK)'}`;
  }

  /**
   * T-SQL has no `RECURSIVE` keyword, and stops a recursive CTE after 100 levels unless the statement sets a limit.
   * 1000 is MySQL's limit: a cycle in the data fails at the server instead of running until a timeout.
   */
  public recursive(builder: IWithRecursiveBuilder): ICompilerOutput {
    // whereIn() and whereExist() are the only ways a select becomes a sub-select, and both correlate it.
    if (this._builder.CorrelationSource !== undefined) {
      throw new NotSupported(
        `a recursive CTE query of ${this._builder.Table} cannot be a sub-select (whereIn / whereExist) on SQL Server, which allows WITH only at the start of a statement: run the recursive query first and pass its keys`,
      );
    }

    if (this._builder.IsDistinct) {
      throw new NotSupported(`distinct() is not supported on a recursive CTE query of ${this._builder.Table} on SQL Server, which forbids DISTINCT in the recursive member: remove duplicate rows in code`);
    }

    const statement = builder.CteRecursive!.build();
    const columnList = statement.Statements[0] ? `(${statement.Statements[0]})` : '';

    return {
      bindings: statement.Bindings,
      expression: `WITH recursive_cte${columnList} AS ( ${statement.Statements[1]} UNION ALL ${statement.Statements[2]} ) SELECT * FROM recursive_cte OPTION (MAXRECURSION 1000)`,
    };
  }
}

@NewInstance()
export class MsSqlDeleteQueryCompiler extends SqlDeleteQueryCompiler {
  public compile() {
    this.refuseAggregateConditions();
    const _bindings = [];
    const _from = this.from();
    const _where = this.where(this._builder);
    const _expression = _from + (_where.expression ? ` WHERE ${_where.expression}` : '');

    _bindings.push(...(_where.bindings ?? []));

    return {
      bindings: _bindings,
      expression: _expression.trim(),
    };
  }

  protected from() {
    const lBuilder = this._builder;
    const limits = lBuilder.getLimits();

    return `DELETE ${(limits.limit ?? 0) > 0 ? `TOP (${limits.limit}) ` : ''}FROM ${this._container.resolve(TableAliasCompiler).compile(this._builder)}`;
  }
}

@NewInstance()
export class MsSqlTableAliasCompiler implements TableAliasCompiler {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  public compile(builder: IQueryBuilder, tbl?: string) {
    let table = msSqlTableName(this.Quoter, tbl ? tbl : builder.Table, builder.Database, connectionSchema(builder.Driver.Options));

    if (builder.TableAlias) {
      table += ` as ${this.Quoter.quote(builder.TableAlias)}`;
    }

    return table;
  }
}

/** The table is named in the connection's `Options.Schema`, the schema every other statement of the driver reads it from. */
@NewInstance()
export class MsSqlIndexQueryCompiler extends SqlIndexQueryCompiler {
  public compile(): ICompilerOutput {
    if (this._builder.Drop) {
      return { bindings: [], expression: this._drop() };
    }

    return {
      bindings: [],
      expression: `CREATE ${this._builder.Unique ? 'UNIQUE ' : ''}INDEX ${this.Quoter.quote(this._builder.Name)} ON ${this._table()} (${this._builder.Columns.map((c) => this.Quoter.quote(c)).join(',')})${this._nullsNotDistinct()};`,
    };
  }

  protected _drop(): string {
    return `DROP INDEX ${this.Quoter.quote(this._builder.Name)} ON ${this._table()}`;
  }

  protected _table(): string {
    return msSqlTableName(this.Quoter, this._builder.Table, undefined, connectionSchema(this._builder.Driver.Options));
  }
}

@NewInstance()
@Inject(Container)
export class MsSqlCreateViewCompiler extends SqlCreateViewQueryCompiler {
  protected Engine = 'mssql';

  constructor(container: Container, builder: CreateViewQueryBuilder) {
    super(container, builder);
  }

  protected _replace(): string {
    return this.builder.Replace ? 'OR ALTER' : '';
  }

  protected _name(): string {
    if (this.builder.Database) {
      throw new MethodNotImplemented('mssql does not allow a database prefix on CREATE VIEW, connect to that database instead');
    }

    return super._name();
  }

  protected _body(): string {
    const body = this.builder.Body;

    if (body instanceof SelectQueryBuilder && body.CteRecursive) {
      throw new NotSupported(
        `a recursive CTE query of ${body.Table} cannot be the body of view ${this.builder.Table} on SQL Server: a view cannot carry OPTION (MAXRECURSION 1000), so a query over the view would fail on a tree deeper than 100 levels; run the recursive query itself`,
      );
    }

    return super._body();
  }

  protected _checkOption(): string {
    const option = this.builder.CheckOption;

    if (!option) {
      return '';
    }

    return option === true ? 'WITH CHECK OPTION' : this.unsupported(`WITH ${option} CHECK OPTION`);
  }
}

/**
 * T-SQL renames a table or a column with `sp_rename`, a complete statement that needs the
 * table's qualified name, which the column compiler never sees - so renames are written here.
 */
@NewInstance()
@Inject(Container)
export class MsSqlAlterTableQueryCompiler extends SqlAlterTableQueryCompiler {
  @Autoinject(IdentifierQuoter)
  public Quoter: IdentifierQuoter;

  public compile(): ICompilerOutput[] {
    const alter = this._table();
    const outputs: ICompilerOutput[] = this.builder.DroppedColumns.map((c) => ({ bindings: [], expression: `${alter} DROP COLUMN ${this.Quoter.quote(c)}` }));

    for (const column of this.builder.Columns as AlterColumnQueryBuilder[]) {
      if (column.AlterType === ColumnAlterationType.Rename) {
        outputs.push(this._rename(`${this._objectName()}.${this.Quoter.quote(column.OldName)}`, column.Name, 'COLUMN'));
        continue;
      }

      const output = this.container.resolve<AlterColumnQueryCompiler>(AlterColumnQueryCompiler, [column]).compile();
      if ((output.expression ?? '').trim().length !== 0) {
        outputs.push({ bindings: output.bindings, expression: `${alter} ${output.expression}` });
      }
    }

    // last, so every statement above still finds the table under its current name
    if (this.builder.NewTableName) {
      outputs.push(this._rename(this._objectName(), this.builder.NewTableName));
    }

    return outputs;
  }

  /** sp_rename takes `schema.table`; a database prefix goes on the procedure instead. */
  protected _objectName(): string {
    const schema = connectionSchema(this.builder.Driver.Options);
    return `${schema ? `${this.Quoter.quote(schema)}.` : ''}${this.Quoter.quote(this.builder.Table)}`;
  }

  /** The new name is taken literally - brackets in it would become part of the name. */
  protected _rename(objectName: string, newName: string, type?: string): ICompilerOutput {
    const procedure = this.builder.Database ? `${this.Quoter.quote(this.builder.Database)}.sys.sp_rename` : 'sp_rename';

    return {
      bindings: [],
      expression: `EXEC ${procedure} N'${escapeTsqlLiteral(objectName)}', N'${escapeTsqlLiteral(newName)}'${type ? `, N'${type}'` : ''}`,
    };
  }
}

/**
 * `ADD` takes no COLUMN keyword and no AFTER. `ALTER COLUMN` restates only type, collation and
 * nullability: defaults, identity and keys are constraints T-SQL changes with their own statements.
 */
@NewInstance()
@Inject(Container)
export class MsSqlAlterColumnQueryCompiler extends SqlAlterColumnQueryCompiler {
  protected _add(definition: string): string | null {
    if (this.builder.AfterColumn) {
      throw new NotSupported('mssql cannot place a column AFTER another, it is always appended');
    }

    return `ADD ${definition}${this.builder.PrimaryKey ? ' PRIMARY KEY' : ''}`;
  }

  protected _modify(definition: string): string | null {
    if (this.builder.Default || this.builder.AutoIncrement || this.builder.PrimaryKey || this.builder.Unique) {
      throw new NotSupported('mssql ALTER COLUMN changes only type, collation and nullability; alter defaults, identity and keys as constraints with raw statements');
    }

    // explicit NULL, otherwise the session's ANSI_NULL_DFLT setting decides
    return `ALTER COLUMN ${definition}${this.builder.NotNull ? '' : ' NULL'}`;
  }

  protected _rename(): string | null {
    throw new NotSupported('mssql renames a column with sp_rename, which only MsSqlAlterTableQueryCompiler can write');
  }
}

/** T-SQL has no `CREATE TABLE ... LIKE`; `SELECT ... INTO` would drop keys, constraints and defaults, so a clone is refused rather than copied lossily. */
@NewInstance()
export class MsSqlTableCloneQueryCompiler extends TableCloneQueryCompiler {
  constructor(protected builder: CloneTableQueryBuilder) {
    super();
  }

  public compile(): ICompilerOutput[] {
    throw new MethodNotImplemented('table clone is not supported on mssql');
  }
}
